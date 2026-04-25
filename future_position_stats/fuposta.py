"""
fuposta.py — v6
===============
Queries kalaMaps_h3_Stats (streaming Welford + tdigest accumulators).

Endpoint: GET /api/query?lat=...&lon=...&course=...&detail=full
  lat, lon  — required
  course    — optional (0-360)
  detail    — optional; "full" returns all 12 direction bins

Response modes:
  course provided        → stats for nearest bin (current cell) + nearest bin (next cell)
  course omitted         → all-direction aggregate for the cell
  course + detail=full   → all 12 direction bins (routing / full profile use case)

Fallback cascade (6 tiers, resolved in a single DB round-trip via UNION ALL):
  Tier 1 — exact hour-of-week (time_bin = dow*24+hour),       n >= 50
  Tier 2 — same clock-hour across all weekdays,               n >= 30
  Tier 3 — all-time for this cell,                            n >= 10
  Tier 4 — h3_grid_disk ring-1 neighbors, hour-of-week,       n >= 3
  Tier 5 — h3_grid_disk ring-1 neighbors, hour-of-day,        n >= 3
  Tier 6 — h3_grid_disk ring-1 neighbors, all-time,           n >= 3

v6 changes vs v5:
  - ThreadedConnectionPool(1, 20) replaces SimpleConnectionPool(1, 1) to
    prevent PoolError under concurrent WSGI workers.
  - All 3 response modes now execute a single SQL round-trip (UNION ALL with
    DISTINCT ON tier priority) instead of up to 12 sequential queries.
"""

import math
import os
import time

import h3
import psycopg2
import psycopg2.pool
from flask import Flask, Blueprint, g, jsonify, request
from flask_cors import CORS
from datetime import datetime

app = Flask(__name__)
CORS(app)

DB_CONFIG = {
    'dbname':   os.environ.get('POSTGRES_DB',       'traccar_db'),
    'user':     os.environ.get('POSTGRES_USER',     'kalamaps_user'),
    'password': os.environ.get('POSTGRES_PASSWORD', 'kalaMaps'),
    'host':     os.environ.get('POSTGRES_HOST',     'kalamaps_postgis'),
    'port':     int(os.environ.get('POSTGRES_PORT', '5432')),
}

H3_RES = 12

# ── Fallback thresholds ───────────────────────────────────────────────────────
# Expected n per (time_bin × dir_bin) ≈ total_cell_n / 168 / 12 ≈ 19.
# Tier 1 at n≥50 requires ~2-3 years of consistent coverage at that exact hour.
# Tier 2 (24h collapse) has ~7× more data → n≥30 is safely reachable.
# Tier 3 (all-time) has ~133× more data → n≥10 is nearly always met.
# Tiers 4-6 (grid_disk) are a spatial fallback; accept any n≥3.
T1 = 25   # hour_of_week
T2 = 30   # hour_of_day
T3 = 25   # all_time
T4 = 10   # grid_disk (all three sub-tiers)

TIER_LABELS = {
    1: 'hour_of_week',
    2: 'hour_of_day',
    3: 'all_time',
    4: 'grid_disk/hour_of_week',
    5: 'grid_disk/hour_of_day',
    6: 'grid_disk/all_time',
}

# ThreadedConnectionPool is safe for concurrent WSGI workers (gunicorn threads
# or multiple workers sharing the pool object).  max=20 matches a typical
# gunicorn --workers 4 --threads 4 deployment with headroom.
_pool = psycopg2.pool.ThreadedConnectionPool(1, 20, **DB_CONFIG)

blueprint = Blueprint('blueprint', __name__)


@blueprint.before_request
def before_request():
    g.start_time = time.time()


@blueprint.after_request
def after_request(response):
    elapsed = time.time() - g.start_time
    response.headers['X-Total-Response-Time'] = f'{elapsed:.6f}s'
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type,Authorization'
    response.headers['Access-Control-Allow-Methods'] = 'GET,PUT,POST,DELETE,OPTIONS'
    return response


@blueprint.route('/test')
def test():
    return 'test success'


# ── H3 geometry ───────────────────────────────────────────────────────────────

def _bearing(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(math.radians, [lat1, lon1, lat2, lon2])
    dlon = lon2 - lon1
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def _circ_diff(a, b):
    d = abs(a - b) % 360
    return min(d, 360 - d)


_bin_cache: dict = {}


def get_bin_bearings(cell_str: str) -> list:
    """12 sorted bin-center bearings for the cell (cached)."""
    if cell_str in _bin_cache:
        return _bin_cache[cell_str]
    clat, clon = h3.cell_to_latlng(cell_str)
    edge_b = sorted(
        _bearing(clat, clon, *h3.cell_to_latlng(n))
        for n in (set(h3.grid_disk(cell_str, 1)) - {cell_str})
    )
    vertex_b = [
        ((edge_b[i] + ((edge_b[(i + 1) % 6] - edge_b[i]) % 360) / 2) % 360)
        for i in range(6)
    ]
    bearings = sorted(edge_b + vertex_b)
    _bin_cache[cell_str] = bearings
    return bearings


def next_cell_in_direction(cell_str: str, course: float) -> str:
    """Return the H3 neighbor whose centroid is most directly in the direction of course."""
    clat, clon = h3.cell_to_latlng(cell_str)
    neighbors = list(set(h3.grid_disk(cell_str, 1)) - {cell_str})
    return min(
        neighbors,
        key=lambda n: _circ_diff(course, _bearing(clat, clon, *h3.cell_to_latlng(n)))
    )


def neighbor_ints(cell_str: str) -> list:
    """Integer h3_index values for ring-1 neighbors (excluding center)."""
    return [int(n, 16) for n in (set(h3.grid_disk(cell_str, 1)) - {cell_str})]


# ── Direction-bin geometry ─────────────────────────────────────────────────────

BIN_COUNT      = 12
BIN_OUTER_FRAC = 0.25   # outer fraction of a bin that triggers boundary pair-merge


def _nearest_bin_with_offset(course: float, bearings: list) -> tuple[int, float]:
    """Return (bin_index, angular_offset_from_center)."""
    idx = min(range(BIN_COUNT), key=lambda i: _circ_diff(course, bearings[i]))
    return idx, _circ_diff(course, bearings[idx])


def _neighbour_bin(nearest: int, course: float, bearings: list) -> int:
    """Adjacent bin the course leans toward."""
    prev = (nearest - 1) % BIN_COUNT
    nxt  = (nearest + 1) % BIN_COUNT
    return prev if _circ_diff(course, bearings[prev]) < _circ_diff(course, bearings[nxt]) else nxt


def _bin_half_width(nearest: int, bearings: list) -> float:
    """Half-angular-width of a bin, derived from actual neighbour spacing."""
    prev = (nearest - 1) % BIN_COUNT
    nxt  = (nearest + 1) % BIN_COUNT
    return (_circ_diff(bearings[nearest], bearings[prev]) +
            _circ_diff(bearings[nearest], bearings[nxt])) / 4


def _bin_pair(course: float, bearings: list) -> tuple[int, int, float, bool]:
    """
    Return (primary, secondary, offset, rolled_up).
    When course is in the outer BIN_OUTER_FRAC of the bin, secondary is the
    adjacent neighbour so SQL uses direction_bin IN (primary, secondary).
    Otherwise secondary == primary, which degrades to = primary with no extra rows.
    """
    nearest, offset = _nearest_bin_with_offset(course, bearings)
    half_width      = _bin_half_width(nearest, bearings)
    in_outer        = offset > half_width * (1.0 - BIN_OUTER_FRAC)
    secondary       = _neighbour_bin(nearest, course, bearings) if in_outer else nearest
    return nearest, secondary, offset, in_outer


# ── Stats derivation ──────────────────────────────────────────────────────────

def derive_stats(row: dict, resolution: str, bin_bearing: float = None) -> dict:
    n         = row['n']
    sum_speed = row['sum_speed']
    m2        = row['m2']
    sum_cos   = row['sum_cos']
    sum_sin   = row['sum_sin']
    pcts      = row['percentiles']

    mean    = sum_speed / n if n else 0.0
    stddev  = math.sqrt(max(m2 / n, 0.0)) if n > 1 else 0.0
    heading = (math.degrees(math.atan2(sum_sin, sum_cos)) + 360) % 360 if n else None
    r_bar   = math.sqrt(sum_cos ** 2 + sum_sin ** 2) / n if n else 0.0

    out = {
        'n':            n,
        'resolution':   resolution,
        'mean_speed':   round(mean,    2),
        'stddev':       round(stddev,  2),
        'mean_heading': round(heading, 1) if heading is not None else None,
        'r_bar':        round(r_bar,   3),
    }

    if bin_bearing is not None:
        out['bin_bearing'] = round(bin_bearing, 1)

    if pcts is not None:
        out['p05'] = round(pcts[0], 2)
        out['p25'] = round(pcts[1], 2)
        out['p50'] = round(pcts[2], 2)
        out['p75'] = round(pcts[3], 2)
        out['p95'] = round(pcts[4], 2)
        out['iqr'] = round(pcts[3] - pcts[1], 2)

    return out


# ── SQL — unified single-round-trip UNION ALL queries ────────────────────────
#
# Each mode fires one query that covers all 6 fallback tiers.  PostgreSQL
# evaluates every UNION ALL branch and the planner can use indexes for each;
# DISTINCT ON (key) ORDER BY key, tier then selects the minimum tier (highest
# priority) that returned rows for each key.
#
# %% in f-strings → %% in the resulting string → psycopg2 renders as literal %
# in the final SQL (correct for `time_bin %% 24`).

_AGG = (
    "SUM(n)::bigint AS n, "
    "SUM(sum_speed) AS sum_speed, "
    "SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(n, 0))"
    " - SUM(sum_speed)^2 / NULLIF(SUM(n), 0) AS m2, "
    "SUM(sum_cos) AS sum_cos, "
    "SUM(sum_sin) AS sum_sin, "
    "tdigest(t_digest_state) AS td"
)

_PCTS = (
    "(SELECT tdigest_percentile(t, ARRAY[0.05,0.25,0.50,0.75,0.95])"
    " FROM (VALUES (td)) v(t)) AS percentiles"
)

_TBL = 'public."kalaMaps_h3_Stats"'

# ── Mode A: current + next cell ───────────────────────────────────────────────
# direction_bin IN (%s, %s) is used for both cells.  When the course is in the
# inner 75% of a bin, both params are the same index (IN (x,x) = = x).  When
# in the outer 25%, the two params are adjacent bins so SQL merges them exactly
# via the tdigest() aggregate — correct variance and real percentiles.
#
# Parameters (44 total, in order):
#   cur T1: h3_int,   time_bin,     dir_a, dir_b
#   cur T2: h3_int,   current_hour, dir_a, dir_b
#   cur T3: h3_int,   dir_a, dir_b
#   cur T4: nbr_ints, time_bin,     dir_a, dir_b
#   cur T5: nbr_ints, current_hour, dir_a, dir_b
#   cur T6: nbr_ints, dir_a, dir_b
#   nxt T1: nxt_int,  time_bin,     nxt_a, nxt_b
#   nxt T2: nxt_int,  current_hour, nxt_a, nxt_b
#   nxt T3: nxt_int,  nxt_a, nxt_b
#   nxt T4: nxt_nbrs, time_bin,     nxt_a, nxt_b
#   nxt T5: nxt_nbrs, current_hour, nxt_a, nxt_b
#   nxt T6: nxt_nbrs, nxt_a, nxt_b
SQL_MODE_A = f"""
WITH tiers AS (
    SELECT 'cur'::text AS cid, 1::smallint AS tier, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND time_bin = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T1}
  UNION ALL
    SELECT 'cur', 2, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND (time_bin %% 24) = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 'cur', 3, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T3}
  UNION ALL
    SELECT 'cur', 4, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND time_bin = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'cur', 5, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND (time_bin %% 24) = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'cur', 6, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'nxt'::text, 1, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND time_bin = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T1}
  UNION ALL
    SELECT 'nxt', 2, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND (time_bin %% 24) = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 'nxt', 3, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T3}
  UNION ALL
    SELECT 'nxt', 4, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND time_bin = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'nxt', 5, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND (time_bin %% 24) = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'nxt', 6, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T4}
),
best AS (
    SELECT DISTINCT ON (cid) cid, tier, n, sum_speed, m2, sum_cos, sum_sin, td
    FROM tiers ORDER BY cid, tier
)
SELECT cid, tier, n, sum_speed, m2, sum_cos, sum_sin, {_PCTS}
FROM best
"""

# ── Mode B: no course, all-direction aggregate ────────────────────────────────
# Parameters (11 total):
#   T1: h3_int, time_bin
#   T2: h3_int, current_hour
#   T3: h3_int
#   T4: nbr_ints, time_bin
#   T5: nbr_ints, current_hour
#   T6: nbr_ints
SQL_MODE_B = f"""
WITH tiers AS (
    SELECT 1::smallint AS tier, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND time_bin = %s
      HAVING SUM(n) >= {T1}
  UNION ALL
    SELECT 2, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND (time_bin %% 24) = %s
      HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 3, {_AGG}
      FROM {_TBL} WHERE h3_index = %s
      HAVING SUM(n) >= {T3}
  UNION ALL
    SELECT 4, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND time_bin = %s
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 5, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND (time_bin %% 24) = %s
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 6, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s)
      HAVING SUM(n) >= {T4}
)
SELECT tier, n, sum_speed, m2, sum_cos, sum_sin, {_PCTS}
FROM tiers ORDER BY tier LIMIT 1
"""

# ── Mode C: full 12-bin profile, all direction bins ───────────────────────────
# Parameters (11 total, same order as Mode B):
#   T1: h3_int, time_bin
#   T2: h3_int, current_hour
#   T3: h3_int
#   T4: nbr_ints, time_bin
#   T5: nbr_ints, current_hour
#   T6: nbr_ints
# Returns up to 12 rows (one per direction_bin), each at its best available tier.
SQL_MODE_C = f"""
WITH tiers AS (
    SELECT 1::smallint AS tier, direction_bin, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND time_bin = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T1}
  UNION ALL
    SELECT 2, direction_bin, {_AGG}
      FROM {_TBL} WHERE h3_index = %s AND (time_bin %% 24) = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 3, direction_bin, {_AGG}
      FROM {_TBL} WHERE h3_index = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T3}
  UNION ALL
    SELECT 4, direction_bin, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND time_bin = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 5, direction_bin, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s) AND (time_bin %% 24) = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 6, direction_bin, {_AGG}
      FROM {_TBL} WHERE h3_index = ANY(%s)
      GROUP BY direction_bin HAVING SUM(n) >= {T4}
),
best AS (
    SELECT DISTINCT ON (direction_bin) direction_bin, tier, n, sum_speed, m2, sum_cos, sum_sin, td
    FROM tiers ORDER BY direction_bin, tier
)
SELECT direction_bin, tier, n, sum_speed, m2, sum_cos, sum_sin, {_PCTS}
FROM best ORDER BY direction_bin
"""

# Column name tuples for dict(zip(...)) unpacking
_COLS_A = ('cid', 'tier', 'n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')
_COLS_B = ('tier', 'n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')
_COLS_C = ('direction_bin', 'tier', 'n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')


# ── Parameter builders ────────────────────────────────────────────────────────

def _params_mode_a(h3_int, nbr_ints, time_bin, current_hour, dir_a, dir_b,
                   nxt_int, nxt_nbrs, nxt_a, nxt_b):
    return (
        h3_int,   time_bin,      dir_a, dir_b,   # cur T1
        h3_int,   current_hour,  dir_a, dir_b,   # cur T2
        h3_int,   dir_a, dir_b,                  # cur T3
        nbr_ints, time_bin,      dir_a, dir_b,   # cur T4
        nbr_ints, current_hour,  dir_a, dir_b,   # cur T5
        nbr_ints, dir_a, dir_b,                  # cur T6
        nxt_int,  time_bin,      nxt_a, nxt_b,   # nxt T1
        nxt_int,  current_hour,  nxt_a, nxt_b,   # nxt T2
        nxt_int,  nxt_a, nxt_b,                  # nxt T3
        nxt_nbrs, time_bin,      nxt_a, nxt_b,   # nxt T4
        nxt_nbrs, current_hour,  nxt_a, nxt_b,   # nxt T5
        nxt_nbrs, nxt_a, nxt_b,                  # nxt T6
    )


def _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour):
    return (
        h3_int,   time_bin,      # T1
        h3_int,   current_hour,  # T2
        h3_int,                  # T3
        nbr_ints, time_bin,      # T4
        nbr_ints, current_hour,  # T5
        nbr_ints,                # T6
    )


# ── Route ─────────────────────────────────────────────────────────────────────

@blueprint.route('/query', methods=['GET'])
def query():
    lat    = request.args.get('lat',    type=float)
    lon    = request.args.get('lon',    type=float)
    course = request.args.get('course', type=float, default=None)
    detail = request.args.get('detail', default='').lower()

    if lat is None or lon is None:
        return jsonify({'error': 'lat and lon are required'}), 400

    cell_str = h3.latlng_to_cell(lat, lon, H3_RES)
    h3_int   = int(cell_str, 16)
    nbr_ints = neighbor_ints(cell_str)

    now          = datetime.now()
    time_bin     = now.weekday() * 24 + now.hour
    current_hour = now.hour

    t_db = time.time()
    conn = _pool.getconn()
    cur  = conn.cursor()
    try:
        # ── Mode C: full 12-bin profile ───────────────────────────────────────
        if detail == 'full':
            bin_bearings = get_bin_bearings(cell_str)
            nearest_bin  = None
            if course is not None:
                nearest_bin = min(range(12), key=lambda i: _circ_diff(course, bin_bearings[i]))

            cur.execute(SQL_MODE_C, _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour))
            rows = [dict(zip(_COLS_C, r)) for r in cur.fetchall()]
            db_ms = (time.time() - t_db) * 1000

            if not rows:
                return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

            # Best (lowest) tier used across all returned bins
            best_tier = min(r['tier'] for r in rows)
            resolution_used = TIER_LABELS[best_tier]

            data_by_bin = {r['direction_bin']: r for r in rows}
            bins_out = []
            for i, bearing in enumerate(bin_bearings):
                if i not in data_by_bin:
                    continue
                r = data_by_bin[i]
                resolution = TIER_LABELS[r['tier']]
                s = derive_stats(r, resolution, bin_bearing=bearing)
                s['direction_bin']     = i
                s['nearest_to_course'] = (i == nearest_bin)
                bins_out.append(s)

            return jsonify({
                'cell':            cell_str,
                'h3_resolution':   H3_RES,
                'time_bin':        time_bin,
                'resolution_used': resolution_used,
                'db_ms':           round(db_ms, 2),
                'course_provided': course,
                'nearest_bin':     nearest_bin,
                'bins':            bins_out,
            })

        # ── Mode A: course provided → current cell + next cell ────────────────
        if course is not None:
            bin_bearings                    = get_bin_bearings(cell_str)
            cur_a, cur_b, offset, rolled_up = _bin_pair(course, bin_bearings)
            bin_bearing                     = bin_bearings[cur_a]

            nxt_str                          = next_cell_in_direction(cell_str, course)
            nxt_int                          = int(nxt_str, 16)
            nxt_nbrs                         = neighbor_ints(nxt_str)
            nxt_bins                         = get_bin_bearings(nxt_str)
            nxt_a, nxt_b, _, nxt_rolled_up   = _bin_pair(course, nxt_bins)
            nxt_bearing                      = nxt_bins[nxt_a]

            params = _params_mode_a(
                h3_int, nbr_ints, time_bin, current_hour, cur_a, cur_b,
                nxt_int, nxt_nbrs, nxt_a, nxt_b,
            )
            cur.execute(SQL_MODE_A, params)
            rows = {r[0]: dict(zip(_COLS_A, r)) for r in cur.fetchall()}
            db_ms = (time.time() - t_db) * 1000

            cur_row = rows.get('cur')
            nxt_row = rows.get('nxt')

            if cur_row is None and nxt_row is None:
                return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

            def _to_stats(row, bearing, is_rolled_up):
                if row is None:
                    return None
                s = derive_stats(row, TIER_LABELS[row['tier']], bearing)
                if is_rolled_up:
                    s['rolled_up'] = True
                return s

            return jsonify({
                'cell':          cell_str,
                'next_cell':     nxt_str,
                'h3_resolution': H3_RES,
                'time_bin':      time_bin,
                'course':        course,
                'bin_bearing':   round(bin_bearing, 1),
                'bin_offset':    round(offset, 2),
                'db_ms':         round(db_ms, 2),
                'current':       _to_stats(cur_row, bin_bearing, rolled_up),
                'next':          _to_stats(nxt_row, nxt_bearing, nxt_rolled_up),
            })

        # ── Mode B: no course → all-direction aggregate ───────────────────────
        cur.execute(SQL_MODE_B, _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour))
        row = cur.fetchone()
        db_ms = (time.time() - t_db) * 1000

        if row is None:
            return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

        omni_row = dict(zip(_COLS_B, row))
        resolution = TIER_LABELS[omni_row['tier']]

        return jsonify({
            'cell':            cell_str,
            'h3_resolution':   H3_RES,
            'time_bin':        time_bin,
            'resolution_used': resolution,
            'db_ms':           round(db_ms, 2),
            'stats':           derive_stats(omni_row, resolution),
        })
    finally:
        cur.close()
        _pool.putconn(conn)


app.register_blueprint(blueprint, url_prefix='/api')

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000)
