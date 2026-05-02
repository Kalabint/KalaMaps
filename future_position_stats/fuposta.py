import heapq
import math
import os
import time

import h3
import psycopg2
import psycopg2.pool
from flask import Flask, Blueprint, g, jsonify, request
from flask_cors import CORS
from datetime import datetime

import h3_utils

app = Flask(__name__)
CORS(app)

VERSION = '2.0.0'

DB_CONFIG = {
    'dbname':   os.environ.get('POSTGRES_DB',       'traccar_db'),
    'user':     os.environ.get('POSTGRES_USER',     'kalamaps_user'),
    'password': os.environ.get('POSTGRES_PASSWORD', 'kalaMaps'),
    'host':     os.environ.get('POSTGRES_HOST',     'kalamaps_postgis'),
    'port':     int(os.environ.get('POSTGRES_PORT', '5432')),
}

H3_RES = 12

T1 = 25
T2 = 30
T3 = 25
T4 = 10

N_FLOOR = 10

TIME_STEP_S = 10
MAX_STEPS   = 24

TIER_LABELS = {
    1: 'hour_of_week',
    2: 'hour_of_day',
    3: 'all_time',
    4: 'grid_disk/hour_of_week',
    5: 'grid_disk/hour_of_day',
    6: 'grid_disk/all_time',
}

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


@blueprint.route('/version')
def version():
    return jsonify({'version': VERSION})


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

_COLS_A = ('cid', 'tier', 'n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')
_COLS_B = ('tier', 'n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')
_COLS_C = ('direction_bin', 'tier', 'n', 'sum_speed', 'm2', 'sum_cos', 'sum_sin', 'percentiles')


def _params_mode_a(h3_int, nbr_ints, time_bin, current_hour, dir_a, dir_b,
                   nxt_int, nxt_nbrs, nxt_a, nxt_b):
    return (
        h3_int,   time_bin,      dir_a, dir_b,
        h3_int,   current_hour,  dir_a, dir_b,
        h3_int,   dir_a, dir_b,
        nbr_ints, time_bin,      dir_a, dir_b,
        nbr_ints, current_hour,  dir_a, dir_b,
        nbr_ints, dir_a, dir_b,
        nxt_int,  time_bin,      nxt_a, nxt_b,
        nxt_int,  current_hour,  nxt_a, nxt_b,
        nxt_int,  nxt_a, nxt_b,
        nxt_nbrs, time_bin,      nxt_a, nxt_b,
        nxt_nbrs, current_hour,  nxt_a, nxt_b,
        nxt_nbrs, nxt_a, nxt_b,
    )


def _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour):
    return (
        h3_int,   time_bin,
        h3_int,   current_hour,
        h3_int,
        nbr_ints, time_bin,
        nbr_ints, current_hour,
        nbr_ints,
    )


SQL_ROUTE_ETA = """
WITH
  route_cells(cell, dbin_a, dbin_b, dist_m) AS (VALUES {values}),
  hour_now AS (SELECT EXTRACT(hour FROM NOW())::smallint AS h),
  t1 AS (
    SELECT rc.cell,
           SUM(s.n)::bigint AS n,
           SUM(s.sum_speed) AS ss
    FROM   route_cells rc
    JOIN   kalamaps_h3_stats_24h_by_dir s
               ON  s.h3_index       = rc.cell
               AND s.direction_bin IN (rc.dbin_a, rc.dbin_b)
               AND s.hour_of_day    = (SELECT h FROM hour_now)
    GROUP  BY rc.cell
    HAVING SUM(s.n) >= {n_floor}
  ),
  t2 AS (
    SELECT rc.cell,
           SUM(s.n)::bigint AS n,
           SUM(s.sum_speed) AS ss
    FROM   route_cells rc
    JOIN   kalamaps_h3_stats_by_dir s
               ON  s.h3_index       = rc.cell
               AND s.direction_bin IN (rc.dbin_a, rc.dbin_b)
    GROUP  BY rc.cell
    HAVING SUM(s.n) >= {n_floor}
  ),
  t3 AS (
    SELECT rc.cell,
           s.n::bigint AS n,
           s.sum_speed AS ss,
           s.m2        AS m2
    FROM   route_cells rc
    JOIN   kalamaps_h3_stats_all s ON s.h3_index = rc.cell
    WHERE  s.n >= {n_floor}
  )
SELECT
  rc.cell,
  rc.dist_m,
  CASE
    WHEN t1.n IS NOT NULL THEN t1.ss / t1.n::float8
    WHEN t2.n IS NOT NULL THEN t2.ss / t2.n::float8
    WHEN t3.n IS NOT NULL THEN t3.ss / t3.n::float8
    ELSE NULL
  END AS speed_kmh,
  CASE
    WHEN t1.n IS NOT NULL THEN 1
    WHEN t2.n IS NOT NULL THEN 2
    WHEN t3.n IS NOT NULL THEN 3
    ELSE NULL
  END AS tier,
  t3.m2 AS m2,
  t3.n  AS n_all
FROM   route_cells rc
LEFT   JOIN t1 ON t1.cell = rc.cell
LEFT   JOIN t2 ON t2.cell = rc.cell
LEFT   JOIN t3 ON t3.cell = rc.cell
"""


def _gap_fill(values: list) -> list:
    result = list(values)
    for i, v in enumerate(result):
        if v is None:
            prev = next((result[j] for j in range(i - 1, -1, -1) if result[j] is not None), None)
            nxt  = next((result[j] for j in range(i + 1, len(result)) if result[j] is not None), None)
            if prev is not None and nxt is not None:
                result[i] = (prev + nxt) / 2
            elif prev is not None:
                result[i] = prev
            elif nxt is not None:
                result[i] = nxt
    return result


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
    nbr_ints = h3_utils.neighbor_ints(cell_str)

    now          = datetime.now()
    time_bin     = now.weekday() * 24 + now.hour
    current_hour = now.hour

    t_db = time.time()
    conn = _pool.getconn()
    cur  = conn.cursor()
    try:
        if detail == 'full':
            bin_bearings = h3_utils.cell_bin_centers(cell_str)
            nearest_bin  = None
            if course is not None:
                nearest_bin = min(range(12), key=lambda i: h3_utils.circ_diff(course, bin_bearings[i]))

            cur.execute(SQL_MODE_C, _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour))
            rows  = [dict(zip(_COLS_C, r)) for r in cur.fetchall()]
            db_ms = (time.time() - t_db) * 1000

            if not rows:
                return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

            best_tier   = min(r['tier'] for r in rows)
            data_by_bin = {r['direction_bin']: r for r in rows}
            bins_out    = []
            for i, brg in enumerate(bin_bearings):
                if i not in data_by_bin:
                    continue
                r = data_by_bin[i]
                s = derive_stats(r, TIER_LABELS[r['tier']], bin_bearing=brg)
                s['direction_bin']     = i
                s['nearest_to_course'] = (i == nearest_bin)
                bins_out.append(s)

            return jsonify({
                'cell':            cell_str,
                'h3_resolution':   H3_RES,
                'time_bin':        time_bin,
                'resolution_used': TIER_LABELS[best_tier],
                'db_ms':           round(db_ms, 2),
                'course_provided': course,
                'nearest_bin':     nearest_bin,
                'bins':            bins_out,
            })

        if course is not None:
            bin_bearings = h3_utils.cell_bin_centers(cell_str)
            cur_a, cur_b = h3_utils.bin_pair(course, bin_bearings)
            bin_bearing  = bin_bearings[cur_a]

            nxt_str      = h3_utils.next_cell(cell_str, course)
            nxt_int      = int(nxt_str, 16)
            nxt_nbrs     = h3_utils.neighbor_ints(nxt_str)
            nxt_bins     = h3_utils.cell_bin_centers(nxt_str)
            nxt_a, nxt_b = h3_utils.bin_pair(course, nxt_bins)
            nxt_bearing  = nxt_bins[nxt_a]

            params = _params_mode_a(
                h3_int, nbr_ints, time_bin, current_hour, cur_a, cur_b,
                nxt_int, nxt_nbrs, nxt_a, nxt_b,
            )
            cur.execute(SQL_MODE_A, params)
            rows  = {r[0]: dict(zip(_COLS_A, r)) for r in cur.fetchall()}
            db_ms = (time.time() - t_db) * 1000

            cur_row = rows.get('cur')
            nxt_row = rows.get('nxt')

            if cur_row is None and nxt_row is None:
                return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

            def _to_stats(row, brg):
                return derive_stats(row, TIER_LABELS[row['tier']], brg) if row else None

            return jsonify({
                'cell':          cell_str,
                'next_cell':     nxt_str,
                'h3_resolution': H3_RES,
                'time_bin':      time_bin,
                'course':        course,
                'bin_bearing':   round(bin_bearing, 1),
                'db_ms':         round(db_ms, 2),
                'current':       _to_stats(cur_row, bin_bearing),
                'next':          _to_stats(nxt_row, nxt_bearing),
            })

        cur.execute(SQL_MODE_B, _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour))
        row   = cur.fetchone()
        db_ms = (time.time() - t_db) * 1000

        if row is None:
            return jsonify({'error': 'No data for this location', 'cell': cell_str}), 404

        omni_row   = dict(zip(_COLS_B, row))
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


@blueprint.route('/route-eta', methods=['POST'])
def route_eta():
    body   = request.get_json(force=True, silent=True) or {}
    coords = body.get('coords')
    if not coords or len(coords) < 2:
        return jsonify({'error': 'coords must be a list of at least 2 [lon, lat] pairs'}), 400

    osrm_speed_kmh: float | None = None
    try:
        d_s = float(body['osrm_duration_s'])
        d_m = float(body['osrm_distance_m'])
        if d_s > 0:
            osrm_speed_kmh = (d_m / d_s) * 3.6
    except (KeyError, TypeError, ValueError):
        pass

    segments     = []
    seg_cell_full: list[int | None]   = []
    seg_dist_full: list[float]        = []

    for i in range(len(coords) - 1):
        lon1, lat1 = coords[i]
        lon2, lat2 = coords[i + 1]
        d = h3_utils.haversine_m(lon1, lat1, lon2, lat2)
        seg_dist_full.append(d)
        if d < 0.1:
            seg_cell_full.append(None)
            continue
        b              = h3_utils.bearing(lat1, lon1, lat2, lon2)
        cell_str       = h3.latlng_to_cell(lat1, lon1, H3_RES)
        centers        = h3_utils.cell_bin_centers(cell_str)
        dbin_a, dbin_b = h3_utils.bin_pair(b, centers)
        cell_int       = int(cell_str, 16)
        seg_cell_full.append(cell_int)
        segments.append((cell_int, dbin_a, dbin_b, d))

    if not segments:
        return jsonify({'error': 'Route too short'}), 400

    ordered_cells: list[int]        = []
    cell_dbin:     dict[int, tuple] = {}
    cell_dist:     dict[int, float] = {}
    seen:          set[int]         = set()

    for cell_int, dbin_a, dbin_b, dist_m in segments:
        if cell_int not in seen:
            ordered_cells.append(cell_int)
            cell_dbin[cell_int] = (dbin_a, dbin_b)
            seen.add(cell_int)
        cell_dist[cell_int] = cell_dist.get(cell_int, 0.0) + dist_m

    total_cells = len(ordered_cells)
    values_str  = ',\n    '.join(
        f'({c}::bigint, {cell_dbin[c][0]}::smallint, {cell_dbin[c][1]}::smallint, {cell_dist[c]:.3f}::float8)'
        for c in ordered_cells
    )

    conn = _pool.getconn()
    cur  = conn.cursor()
    try:
        cur.execute(SQL_ROUTE_ETA.format(values=values_str, n_floor=N_FLOOR))
        db_rows = cur.fetchall()
    finally:
        cur.close()
        _pool.putconn(conn)

    db_results: dict[int, dict] = {}
    cells_matched = 0
    for cell_int, dist_m, speed_kmh, tier, m2, n_all in db_rows:
        ss = speed_kmh * n_all if (speed_kmh is not None and n_all) else None
        db_results[cell_int] = {
            'speed_kmh': speed_kmh,
            'tier':      tier,
            'm2':        m2,
            'n':         n_all,
            'ss':        ss,
        }
        if speed_kmh is not None:
            cells_matched += 1

    def _fill(vals, fallback):
        result = _gap_fill(vals)
        if fallback is not None:
            result = [v if v is not None else fallback for v in result]
        return result

    speeds = _fill([db_results.get(c, {}).get('speed_kmh') for c in ordered_cells], osrm_speed_kmh)
    dists  = [cell_dist[c] for c in ordered_cells]

    if all(s is None for s in speeds):
        return jsonify({'error': 'No historical speed data for this route'}), 404

    eta_s       = 0.0
    w_speed_sum = 0.0
    w_speed_den = 0.0

    r8_groups: dict[int, dict] = {}

    for i, (dist, speed) in enumerate(zip(dists, speeds)):
        s = speed or 0.0
        if s <= 0:
            continue
        speed_ms     = s / 3.6
        eta_s       += dist / speed_ms
        w_speed_sum += s * dist
        w_speed_den += dist

        cell_int  = ordered_cells[i]
        cell_hex  = hex(cell_int)[2:]
        r8_parent = int(h3.cell_to_parent(cell_hex, 8), 16)
        g = r8_groups.setdefault(r8_parent, {
            'm2_sum': 0.0, 'ss2n_sum': 0.0,
            'n': 0, 'ss': 0.0, 'dist': 0.0, 'valid': False,
        })
        g['dist'] += dist

        r  = db_results.get(cell_int, {})
        m2 = r.get('m2')
        n  = r.get('n') or 0
        ss = r.get('ss')
        if m2 is not None and n > 1 and ss is not None:
            g['m2_sum']   += m2
            g['ss2n_sum'] += ss * ss / n
            g['n']        += n
            g['ss']       += ss
            g['valid']     = True

    route_var = 0.0
    for g in r8_groups.values():
        if not g['valid'] or g['n'] <= 1 or g['dist'] <= 0:
            continue
        m2_combined = g['m2_sum'] + g['ss2n_sum'] - g['ss'] ** 2 / g['n']
        if m2_combined <= 0:
            continue
        var_ms2    = (m2_combined / (g['n'] - 1)) / (3.6 ** 2)
        mean_ms    = (g['ss'] / g['n']) / 3.6
        if mean_ms <= 0:
            continue
        route_var += (g['dist'] / mean_ms ** 2) ** 2 * var_ms2

    route_sigma = math.sqrt(route_var) if route_var > 0 else 0.0
    p50_speed   = w_speed_sum / w_speed_den if w_speed_den else 0.0

    eta_min_s = max(eta_s - 1.96 * route_sigma, eta_s * 0.5)
    eta_max_s = eta_s + 1.96 * route_sigma

    cell_speed_map: dict[int, float] = {}
    for i, c in enumerate(ordered_cells):
        if speeds[i] is not None:
            cell_speed_map[c] = speeds[i]

    fallback_speed = osrm_speed_kmh or p50_speed or 0.0
    eta_profile = [0.0] * len(coords)
    for i in range(len(seg_dist_full) - 1, -1, -1):
        d = seg_dist_full[i]
        c = seg_cell_full[i]
        s = cell_speed_map.get(c, fallback_speed) if c is not None else fallback_speed
        if s > 0 and d > 0:
            eta_profile[i] = eta_profile[i + 1] + d / (s / 3.6)
        else:
            eta_profile[i] = eta_profile[i + 1]

    return jsonify({
        'eta_s':         round(eta_s,     1),
        'eta_min_s':     round(eta_min_s, 1),
        'eta_max_s':     round(eta_max_s, 1),
        'p50_speed_kmh': round(p50_speed, 1),
        'cells_total':   total_cells,
        'cells_matched': cells_matched,
        'confidence':    round(cells_matched / total_cells, 3) if total_cells else 0,
        'eta_profile':   [round(x, 1) for x in eta_profile],
    })


@blueprint.route('/predict-path', methods=['GET'])
def predict_path():
    lat    = request.args.get('lat',    type=float)
    lon    = request.args.get('lon',    type=float)
    course = request.args.get('course', type=float, default=0.0)
    steps  = min(request.args.get('steps', type=int, default=12), MAX_STEPS)

    if lat is None or lon is None:
        return jsonify({'error': 'lat and lon are required'}), 400

    now          = datetime.now()
    time_bin     = now.weekday() * 24 + now.hour
    current_hour = now.hour

    segments = []
    conn = _pool.getconn()
    cur  = conn.cursor()
    try:
        for _ in range(steps):
            cell_str = h3.latlng_to_cell(lat, lon, H3_RES)
            h3_int   = int(cell_str, 16)
            nbr_ints = h3_utils.neighbor_ints(cell_str)

            centers      = h3_utils.cell_bin_centers(cell_str)
            cur_a, cur_b = h3_utils.bin_pair(course, centers)
            bin_bearing  = centers[cur_a]

            nxt_str      = h3_utils.next_cell(cell_str, course)
            nxt_int      = int(nxt_str, 16)
            nxt_nbrs     = h3_utils.neighbor_ints(nxt_str)
            nxt_bins     = h3_utils.cell_bin_centers(nxt_str)
            nxt_a, nxt_b = h3_utils.bin_pair(course, nxt_bins)

            params = _params_mode_a(
                h3_int, nbr_ints, time_bin, current_hour, cur_a, cur_b,
                nxt_int, nxt_nbrs, nxt_a, nxt_b,
            )
            cur.execute(SQL_MODE_A, params)
            rows = {r[0]: dict(zip(_COLS_A, r)) for r in cur.fetchall()}

            cur_row = rows.get('cur')
            if cur_row is None:
                break

            stats   = derive_stats(cur_row, TIER_LABELS[cur_row['tier']], bin_bearing)
            speed   = stats['mean_speed']
            heading = stats.get('mean_heading') or course

            if speed <= 0:
                break

            step_dist_m      = speed / 3.6 * TIME_STEP_S
            new_lat, new_lon = h3_utils.advance_position(lat, lon, heading, step_dist_m)

            segments.append({
                'lon':       round(lon, 7),
                'lat':       round(lat, 7),
                'speed_kmh': round(speed, 1),
                'heading':   round(heading, 1),
                'eta_s':     TIME_STEP_S,
                'tier':      TIER_LABELS[cur_row['tier']],
            })

            lat, lon, course = new_lat, new_lon, heading
    finally:
        cur.close()
        _pool.putconn(conn)

    return jsonify({
        'segments':  segments,
        'horizon_s': len(segments) * TIME_STEP_S,
    })


FLOOD_FILL_RES  = 10
MAX_FILL_CELLS  = 100_000
_DIJKSTRA_BATCH = 200

_FILL_MIN_OBS_R10 = 5
_FILL_MIN_OBS_R8  = 50
_FILL_MAX_SPEED   = 400.0

_SQL_FILL_R10 = """
SELECT cell_r10,
       sum_speed / NULLIF(n::float8, 0) AS spd
FROM   kalamaps_h3_stats_all_r10
WHERE  cell_r10 = ANY(%s)
  AND  n >= %s
  AND  sum_speed / NULLIF(n::float8, 0) <= %s
"""

_SQL_FILL_R8 = """
SELECT cell_r8,
       sum_speed / NULLIF(n::float8, 0) AS spd
FROM   kalamaps_h3_stats_all_r8
WHERE  cell_r8 = ANY(%s)
  AND  n >= %s
  AND  sum_speed / NULLIF(n::float8, 0) <= %s
"""

_SQL_TOUCHED_R10 = """
SELECT cell_r10
FROM   kalamaps_h3_stats_all_r10
WHERE  cell_r10 = ANY(%s)
  AND  n >= 1
"""


def _speeds_for_cells(cells: list, conn) -> dict:
    if not cells:
        return {}

    cur = conn.cursor()
    result: dict[str, float] = {}
    remaining = list(cells)

    int_to_str = {int(c, 16): c for c in remaining}
    cur.execute(_SQL_FILL_R10, (list(int_to_str.keys()), _FILL_MIN_OBS_R10, _FILL_MAX_SPEED))
    for row in cur.fetchall():
        if row[1] is not None and row[0] in int_to_str:
            result[int_to_str[row[0]]] = float(row[1])
    remaining = [c for c in remaining if c not in result]

    if remaining:
        cur.execute(_SQL_TOUCHED_R10, (list(int_to_str.keys()),))
        touched = {row[0] for row in cur.fetchall()}
        bridge = [c for c in remaining if int(c, 16) in touched]

        if bridge:
            r8_to_r10: dict[int, list[str]] = {}
            for c in bridge:
                parent = int(h3.cell_to_parent(c, 8), 16)
                r8_to_r10.setdefault(parent, []).append(c)

            cur.execute(_SQL_FILL_R8, (list(r8_to_r10.keys()), _FILL_MIN_OBS_R8, _FILL_MAX_SPEED))
            for row in cur.fetchall():
                if row[1] is not None and row[0] in r8_to_r10:
                    spd = float(row[1])
                    for child in r8_to_r10[row[0]]:
                        result[child] = spd

    cur.close()
    return result


@blueprint.route('/reachability', methods=['GET'])
def reachability():
    lat     = request.args.get('lat',     type=float)
    lon     = request.args.get('lon',     type=float)
    minutes = request.args.get('minutes', type=float, default=20.0)

    if lat is None or lon is None:
        return jsonify({'error': 'lat and lon are required'}), 400

    minutes    = min(max(minutes, 1.0), 60.0)
    t_start    = time.time()
    start_cell = h3.latlng_to_cell(lat, lon, FLOOD_FILL_RES)

    heap        = [(0.0, start_cell)]
    visited     = {}
    speed_cache = {}

    conn = _pool.getconn()
    try:
        while heap and len(visited) < MAX_FILL_CELLS:
            batch:    list[tuple[float, str]] = []
            uncached: set[str]               = set()

            while heap and len(batch) < _DIJKSTRA_BATCH:
                cost, cell = heapq.heappop(heap)
                if cell in visited:
                    continue
                if cost > minutes:
                    heap.clear()
                    break
                batch.append((cost, cell))
                for nb in set(h3.grid_disk(cell, 1)) - {cell}:
                    if nb not in speed_cache:
                        uncached.add(nb)

            if uncached:
                fetched = _speeds_for_cells(list(uncached), conn)
                for nb in uncached:
                    speed_cache[nb] = fetched.get(nb)

            for cost, cell in batch:
                if cell in visited:
                    continue
                visited[cell] = cost
                clat, clon = h3.cell_to_latlng(cell)
                for nb in set(h3.grid_disk(cell, 1)) - {cell}:
                    if nb in visited:
                        continue
                    speed_kmh = speed_cache.get(nb)
                    if speed_kmh is None:
                        continue
                    nlat, nlon = h3.cell_to_latlng(nb)
                    dist_m   = h3_utils.haversine_m(clon, clat, nlon, nlat)
                    new_cost = cost + (dist_m / 1000.0) / speed_kmh * 60.0
                    if new_cost <= minutes:
                        heapq.heappush(heap, (new_cost, nb))
    finally:
        _pool.putconn(conn)

    elapsed_ms = (time.time() - t_start) * 1000
    return jsonify({
        'origin_cell': start_cell,
        'max_minutes': minutes,
        'cell_count':  len(visited),
        'elapsed_ms':  round(elapsed_ms, 1),
        'cells': [
            {'h3_index': c, 'minutes': round(v, 2)}
            for c, v in visited.items()
        ],
    })


app.register_blueprint(blueprint, url_prefix='/api')

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000)
