"""
fuposta.py — v4
===============
Queries kalamaps_h3_stats (streaming Welford + tdigest accumulators).

Endpoint: GET /api/query?lat=...&lon=...&course=...&detail=full
  lat, lon  — required
  course    — optional (0-360)
  detail    — optional; "full" returns all 12 direction bins

Response modes:
  course provided        → stats for nearest bin (current cell) + nearest bin (next cell in direction of travel)
  course omitted         → all-direction aggregate for the cell (equivalent to old 0-360 bin)
  course + detail=full   → all 12 direction bins (routing / full profile use case)

Tiered time fallback (applied independently to current and next cell):
  Tier 1 — exact hour-of-week (time_bin = dow*24+hour), n >= 5
  Tier 2 — same clock-hour across all weekdays, n >= 5
  Tier 3 — all-time for this cell, n >= 5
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

_pool = psycopg2.pool.SimpleConnectionPool(1, 1, **DB_CONFIG)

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


# ── Stats derivation ──────────────────────────────────────────────────────────

def derive_stats(row: dict, resolution: str, bin_bearing: float = None) -> dict:
    n         = row['n']
    sum_speed = row['sum_speed']
    m2        = row['m2']
    sum_cos   = row['sum_cos']
    sum_sin   = row['sum_sin']
    pcts      = row['percentiles']

    mean     = sum_speed / n if n else 0.0
    variance = m2 / n        if n > 1 else 0.0
    stddev   = math.sqrt(max(variance, 0.0))
    cv       = stddev / mean if mean else 0.0
    heading  = (math.degrees(math.atan2(sum_sin, sum_cos)) + 360) % 360 if n else None
    r_bar    = math.sqrt(sum_cos ** 2 + sum_sin ** 2) / n if n else 0.0

    out = {
        'n':            n,
        'resolution':   resolution,
        'mean_speed':   round(mean,    2),
        'stddev':       round(stddev,  2),
        'cv':           round(cv,      3),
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


# ── SQL templates ─────────────────────────────────────────────────────────────

# Shared Welford + tdigest aggregation fragment
_AGG_COLS = """
       SUM(n)         AS n,
       SUM(sum_speed) AS sum_speed,
       SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(n, 0))
           - SUM(sum_speed)^2 / NULLIF(SUM(n), 0)  AS m2,
       SUM(sum_cos)   AS sum_cos,
       SUM(sum_sin)   AS sum_sin,
       tdigest(t_digest_state) AS td
"""

# tdigest_percentile is aggregate-only; correlated subquery treats single td as scalar
_PERCENTILE_SUBQ = """(SELECT tdigest_percentile(t, ARRAY[0.05, 0.25, 0.50, 0.75, 0.95])
        FROM (VALUES (td)) v(t)) AS percentiles"""

# ── Mode A: single direction bin (course provided, detail != full) ─────────────
# Returns at most one row (the specific direction_bin requested).

def _sql_single_bin(where_extra: str) -> str:
    return f"""
WITH _agg AS (
    SELECT {_AGG_COLS}
    FROM public."kalaMaps_h3_Stats"
    WHERE {where_extra}
    HAVING SUM(n) >= 5
)
SELECT n, sum_speed, m2, sum_cos, sum_sin, {_PERCENTILE_SUBQ}
FROM _agg
"""

SQL_SINGLE_T1 = _sql_single_bin("h3_index = %s AND time_bin = %s        AND direction_bin = %s")
SQL_SINGLE_T2 = _sql_single_bin("h3_index = %s AND (time_bin %% 24) = %s AND direction_bin = %s")
SQL_SINGLE_T3 = _sql_single_bin("h3_index = %s                           AND direction_bin = %s")

TIERS_SINGLE = [
    ('hour_of_week', SQL_SINGLE_T1),
    ('hour_of_day',  SQL_SINGLE_T2),
    ('all_time',     SQL_SINGLE_T3),
]

# ── Mode B: all-direction aggregate (no course) ────────────────────────────────
# Collapses all direction bins into one row — equivalent to the old 0-360 bin.

def _sql_omni(where_extra: str) -> str:
    return f"""
WITH _agg AS (
    SELECT {_AGG_COLS}
    FROM public."kalaMaps_h3_Stats"
    WHERE {where_extra}
    HAVING SUM(n) >= 5
)
SELECT n, sum_speed, m2, sum_cos, sum_sin, {_PERCENTILE_SUBQ}
FROM _agg
"""

SQL_OMNI_T1 = _sql_omni("h3_index = %s AND time_bin = %s")
SQL_OMNI_T2 = _sql_omni("h3_index = %s AND (time_bin %% 24) = %s")
SQL_OMNI_T3 = _sql_omni("h3_index = %s")

TIERS_OMNI = [
    ('hour_of_week', SQL_OMNI_T1),
    ('hour_of_day',  SQL_OMNI_T2),
    ('all_time',     SQL_OMNI_T3),
]

# ── Mode C: full 12-bin profile (detail=full) ─────────────────────────────────

_AGG_BY_BIN = f"direction_bin, {_AGG_COLS}"
_OUTER_FULL = f"""
SELECT direction_bin, n, sum_speed, m2, sum_cos, sum_sin, {_PERCENTILE_SUBQ}
FROM _agg
"""

SQL_FULL_T1 = f"""
WITH _agg AS (
    SELECT {_AGG_BY_BIN}
    FROM public."kalaMaps_h3_Stats"
    WHERE h3_index = %s AND time_bin = %s
    GROUP BY direction_bin HAVING SUM(n) >= 5
) {_OUTER_FULL}"""

SQL_FULL_T2 = f"""
WITH _agg AS (
    SELECT {_AGG_BY_BIN}
    FROM public."kalaMaps_h3_Stats"
    WHERE h3_index = %s AND (time_bin %% 24) = %s
    GROUP BY direction_bin HAVING SUM(n) >= 5
) {_OUTER_FULL}"""

SQL_FULL_T3 = f"""
WITH _agg AS (
    SELECT {_AGG_BY_BIN}
    FROM public."kalaMaps_h3_Stats"
    WHERE h3_index = %s
    GROUP BY direction_bin HAVING SUM(n) >= 5
) {_OUTER_FULL}"""

TIERS_FULL = [
    ('hour_of_week', SQL_FULL_T1),
    ('hour_of_day',  SQL_FULL_T2),
    ('all_time',     SQL_FULL_T3),
]

# ── Database fetch helpers ────────────────────────────────────────────────────

COLS_FLAT = ('n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')
COLS_BINS  = ('direction_bin',) + COLS_FLAT


def _fetch_one(cur, tiers, params_map) -> tuple:
    """Try tiers until a row is found. Returns (row_dict, label) or (None, 'no_data')."""
    for label, sql in tiers:
        cur.execute(sql, params_map[label])
        rows = cur.fetchall()
        if rows:
            return dict(zip(COLS_FLAT, rows[0])), label
    return None, 'no_data'


def _fetch_bins(cur, tiers, params_map) -> tuple:
    """Try tiers until rows are found. Returns (list[dict], label) or ([], 'no_data')."""
    for label, sql in tiers:
        cur.execute(sql, params_map[label])
        rows = cur.fetchall()
        if rows:
            return [dict(zip(COLS_BINS, r)) for r in rows], label
    return [], 'no_data'


def _params(h3_int, time_bin, current_hour, direction_bin=None):
    if direction_bin is None:
        return {
            'hour_of_week': (h3_int, time_bin),
            'hour_of_day':  (h3_int, current_hour),
            'all_time':     (h3_int,),
        }
    return {
        'hour_of_week': (h3_int, time_bin,     direction_bin),
        'hour_of_day':  (h3_int, current_hour, direction_bin),
        'all_time':     (h3_int,               direction_bin),
    }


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

    now          = datetime.now()
    time_bin     = now.weekday() * 24 + now.hour
    current_hour = now.hour

    t_db = time.time()
    conn = _pool.getconn()
    cur  = conn.cursor()
    try:
        # ── Mode C: full 12-bin profile ───────────────────────────────────────────
        if detail == 'full':
            bin_bearings = get_bin_bearings(cell_str)
            nearest_bin  = None
            if course is not None:
                nearest_bin = min(range(12), key=lambda i: _circ_diff(course, bin_bearings[i]))

            rows, resolution = _fetch_bins(cur, TIERS_FULL, _params(h3_int, time_bin, current_hour))
            db_ms = (time.time() - t_db) * 1000

            if not rows:
                return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

            data_by_bin = {r['direction_bin']: r for r in rows}
            bins_out = []
            for i, bearing in enumerate(bin_bearings):
                if i not in data_by_bin:
                    continue
                r = data_by_bin[i]
                s = derive_stats(r, resolution, bin_bearing=bearing)
                s['direction_bin']     = i
                s['nearest_to_course'] = (i == nearest_bin)
                bins_out.append(s)

            return jsonify({
                'cell':            cell_str,
                'h3_resolution':   H3_RES,
                'time_bin':        time_bin,
                'resolution_used': resolution,
                'db_ms':           round(db_ms, 2),
                'course_provided': course,
                'nearest_bin':     nearest_bin,
                'bins':            bins_out,
            })

        # ── Mode A: course provided → current cell + next cell ───────────────────
        if course is not None:
            bin_bearings = get_bin_bearings(cell_str)
            nearest_bin  = min(range(12), key=lambda i: _circ_diff(course, bin_bearings[i]))
            bin_bearing  = bin_bearings[nearest_bin]

            cur_row, cur_res = _fetch_one(
                cur, TIERS_SINGLE,
                _params(h3_int, time_bin, current_hour, direction_bin=nearest_bin)
            )

            nxt_str  = next_cell_in_direction(cell_str, course)
            nxt_int  = int(nxt_str, 16)
            nxt_bins = get_bin_bearings(nxt_str)
            nxt_bin  = min(range(12), key=lambda i: _circ_diff(course, nxt_bins[i]))
            nxt_bearing = nxt_bins[nxt_bin]

            nxt_row, nxt_res = _fetch_one(
                cur, TIERS_SINGLE,
                _params(nxt_int, time_bin, current_hour, direction_bin=nxt_bin)
            )

            db_ms = (time.time() - t_db) * 1000

            if cur_row is None and nxt_row is None:
                return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

            return jsonify({
                'cell':            cell_str,
                'next_cell':       nxt_str,
                'h3_resolution':   H3_RES,
                'time_bin':        time_bin,
                'course':          course,
                'bin_bearing':     round(bin_bearing, 1),
                'db_ms':           round(db_ms, 2),
                'current':         derive_stats(cur_row, cur_res, bin_bearing) if cur_row else None,
                'next':            derive_stats(nxt_row, nxt_res, nxt_bearing) if nxt_row else None,
            })

        # ── Mode B: no course → all-direction aggregate ───────────────────────────
        omni_row, resolution = _fetch_one(
            cur, TIERS_OMNI,
            _params(h3_int, time_bin, current_hour)
        )
        db_ms = (time.time() - t_db) * 1000

        if omni_row is None:
            return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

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
