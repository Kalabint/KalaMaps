import math

import h3
from flask import Blueprint, jsonify, request

import h3_utils
from db import get_conn
from stats import H3_RES, N_FLOOR
from speed_lookup import _gap_fill

bp_route_eta = Blueprint('bp_route_eta', __name__)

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


@bp_route_eta.route('/route-eta', methods=['POST'])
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

    with get_conn() as conn:
        cur = conn.cursor()
        try:
            cur.execute(SQL_ROUTE_ETA.format(values=values_str, n_floor=N_FLOOR))
            db_rows = cur.fetchall()
        finally:
            cur.close()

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
