import math
from datetime import datetime, timezone
from statistics import median

import dir_bins
import h3
import h3.api.basic_int as h3_int
import h3_utils
from db import get_conn
from flask import Blueprint, jsonify, request
from speed_lookup import MAX_FILL_RUN, _gap_fill, jumped_runs
from stats import H3_RES, N_FLOOR

bp_route_eta = Blueprint("bp_route_eta", __name__)

# Floor on every priced cell speed, km/h. km_h3_agg's per-cell mean is time-weighted, so a
# cell a device stood still in reports its dwell. A ~15 m cell costs at most 10.8 s here.
MIN_TRAVERSAL_KMH = 5.0

# Longest stretch of a route priced by one cell, metres: a segment is cut into pieces and each
# priced by the cell in its middle. A router's vertices sit at bends and junctions, and one
# vertex's cell often holds the standing there, not the road that follows. Shorter pieces cost
# time and gain nothing (design/route-eta.md).
SAMPLE_M = 100.0

# Reads the live device/server-blind km_h3_agg directly (no matviews): one primary-key probe per
# route cell, at most 24×12=288 rows, the three tiers summed from it (this hour and these
# directions, these directions, all). A join of the cell list to the table, once per tier, is
# planned as a scan of the whole table on a route of thousands of cells.
# Time-weighted: mean km/h = ss/t. m2 of tier 3 is derived across the hour×dir rows of the cell
# with the parallel-variance combine (SUM(m2) + SUM(ss²/t) − SUM(ss)²/SUM(t)).
SQL_ROUTE_ETA = """
WITH
  route_cells(cell, dbin_a, dbin_b) AS (
    SELECT * FROM unnest(%s::bigint[], %s::smallint[], %s::smallint[])
  ),
  hour_now AS (SELECT EXTRACT(hour FROM NOW())::smallint AS h)
SELECT
  rc.cell,
  CASE
    WHEN a.n1 >= {n_floor} THEN a.ss1 / NULLIF(a.t1, 0)
    WHEN a.n2 >= {n_floor} THEN a.ss2 / NULLIF(a.t2, 0)
    WHEN a.n3 >= {n_floor} THEN a.ss3 / NULLIF(a.t3, 0)
  END AS speed_kmh,
  CASE
    WHEN a.n1 >= {n_floor} THEN 1
    WHEN a.n2 >= {n_floor} THEN 2
    WHEN a.n3 >= {n_floor} THEN 3
  END AS tier,
  a.m2,
  a.t3 AS t_all
FROM route_cells rc
CROSS JOIN LATERAL (
  SELECT SUM(n) FILTER (WHERE mine AND now) AS n1,
         SUM(sum_speed) FILTER (WHERE mine AND now) AS ss1,
         SUM(t) FILTER (WHERE mine AND now) AS t1,
         SUM(n) FILTER (WHERE mine) AS n2,
         SUM(sum_speed) FILTER (WHERE mine) AS ss2,
         SUM(t) FILTER (WHERE mine) AS t2,
         SUM(n) AS n3,
         SUM(sum_speed) AS ss3,
         SUM(t) AS t3,
         SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(t, 0))
           - POWER(SUM(sum_speed), 2) / NULLIF(SUM(t), 0) AS m2
  FROM (
    SELECT s.n, s.sum_speed, s.t, s.m2,
           s.direction_bin IN (rc.dbin_a, rc.dbin_b) AS mine,
           s.hour_of_day = (SELECT h FROM hour_now) AS now
    FROM   km_h3_agg s
    WHERE  s.h3_index = rc.cell
  ) rows
) a
WHERE a.n3 >= {n_floor}
"""


# The route's cells the statistics hold at all: only those need their direction bins.
SQL_HELD = """
SELECT c FROM unnest(%s::bigint[]) c
WHERE EXISTS (SELECT 1 FROM km_h3_agg s WHERE s.h3_index = c)
"""


@bp_route_eta.route("/route-eta", methods=["POST"])
def route_eta():
    body = request.get_json(force=True, silent=True) or {}
    coords = body.get("coords")
    if not coords or len(coords) < 2:
        return jsonify({"error": "coords must be a list of at least 2 [lon, lat] pairs"}), 400

    osrm_speed_kmh: float | None = None
    try:
        d_s = float(body["osrm_duration_s"])
        d_m = float(body["osrm_distance_m"])
        if d_s > 0:
            osrm_speed_kmh = (d_m / d_s) * 3.6
    except (KeyError, TypeError, ValueError):
        pass

    segments = []
    # per route segment: its pieces as (cell, metres)
    seg_pieces: list[list[tuple[int, float]]] = []

    for i in range(len(coords) - 1):
        lon1, lat1 = coords[i]
        lon2, lat2 = coords[i + 1]
        d = h3_utils.haversine_m(lon1, lat1, lon2, lat2)
        pieces = []
        if d >= 0.1:
            bearing = h3_utils.bearing(lat1, lon1, lat2, lon2)
            n = math.ceil(d / SAMPLE_M)
            for k in range(n):
                u = (k + 0.5) / n
                lat, lon = lat1 + (lat2 - lat1) * u, lon1 + (lon2 - lon1) * u
                cell_int = h3_int.latlng_to_cell(lat, lon, H3_RES)
                pieces.append((cell_int, d / n))
                segments.append((cell_int, bearing, d / n))
        seg_pieces.append(pieces)

    if not segments:
        return jsonify({"error": "Route too short"}), 400

    ordered_cells: list[int] = []
    cell_bearing: dict[int, float] = {}
    cell_dist: dict[int, float] = {}

    for cell_int, b, dist_m in segments:
        if cell_int not in cell_bearing:
            ordered_cells.append(cell_int)
            cell_bearing[cell_int] = b
        cell_dist[cell_int] = cell_dist.get(cell_int, 0.0) + dist_m

    total_cells = len(ordered_cells)
    with get_conn() as conn:
        cur = conn.cursor()
        try:
            cur.execute(SQL_HELD, (ordered_cells,))
            # an id means a direction only in its cell
            names = {h3.int_to_str(row[0]): row[0] for row in cur.fetchall()}
            found = dir_bins.pairs(cur, {n: cell_bearing[c] for n, c in names.items()})
            cell_dbin = {names[n]: p for n, p in found.items()}
            cur.execute(
                SQL_ROUTE_ETA.format(n_floor=N_FLOOR),
                (
                    list(cell_dbin),
                    [p[0] for p in cell_dbin.values()],
                    [p[1] for p in cell_dbin.values()],
                ),
            )
            db_rows = cur.fetchall()
            priced = {row[0] for row in db_rows if row[1] is not None}
            jumps = jumped_runs(
                cur,
                ordered_cells,
                [c in priced for c in ordered_cells],
                datetime.now(timezone.utc).hour,
            )
        finally:
            cur.close()

    db_results: dict[int, dict] = {}
    cells_matched = 0
    for cell_int, speed_kmh, tier, m2, t_all in db_rows:
        # Time-weighted: ss = speed_kmh · t (sum_speed). Keep both for the parallel-variance
        # combine below (n_all is no longer the weight; t is).
        ss = speed_kmh * t_all if (speed_kmh is not None and t_all) else None
        db_results[cell_int] = {
            "speed_kmh": speed_kmh,
            "tier": tier,
            "m2": m2,
            "t": t_all,
            "ss": ss,
        }
        if speed_kmh is not None:
            cells_matched += 1

    dists = [cell_dist[c] for c in ordered_cells]
    matched = [db_results.get(c, {}).get("speed_kmh") for c in ordered_cells]

    if all(s is None for s in matched):
        return jsonify({"error": "No historical speed data for this route"}), 404

    # Priced in this order: the cell's own history, the median speed of the earlier passes
    # through a hole they jumped (a tunnel), an interpolated hole of up to MAX_FILL_RUN cells,
    # then the fallback: OSRM's average when the caller supplies it,
    # else the distance-weighted mean of the matched cells.
    fallback_kmh = osrm_speed_kmh
    if fallback_kmh is None:
        num = sum(d * s for d, s in zip(dists, matched) if s is not None)
        den = sum(d for d, s in zip(dists, matched) if s is not None)
        fallback_kmh = num / den if den else None

    jumped = list(matched)
    for i, j, passes in jumps:
        jumped[i:j] = [median(passes)] * (j - i)
    cells_jumped = sum(j - i for i, j, _ in jumps)
    speeds = _gap_fill(jumped, max_run=MAX_FILL_RUN)
    cells_filled = sum(1 for m, s in zip(jumped, speeds) if m is None and s is not None)
    if fallback_kmh is not None:
        speeds = [v if v is not None else fallback_kmh for v in speeds]
    cells_fallback = sum(1 for m, s in zip(matched, speeds) if m is None and s is not None)
    cells_fallback -= cells_filled + cells_jumped
    speeds = [max(s, MIN_TRAVERSAL_KMH) if s is not None else None for s in speeds]

    eta_s = 0.0
    w_speed_sum = 0.0
    w_speed_den = 0.0

    r8_groups: dict[int, dict] = {}

    for i, (dist, speed) in enumerate(zip(dists, speeds)):
        s = speed or 0.0
        if s <= 0:
            continue
        speed_ms = s / 3.6
        eta_s += dist / speed_ms
        w_speed_sum += s * dist
        w_speed_den += dist

        cell_int = ordered_cells[i]
        cell_hex = hex(cell_int)[2:]
        r8_parent = int(h3.cell_to_parent(cell_hex, 8), 16)
        g = r8_groups.setdefault(
            r8_parent,
            {
                "m2_sum": 0.0,
                "ss2t_sum": 0.0,
                "t": 0.0,
                "ss": 0.0,
                "dist": 0.0,
                "valid": False,
            },
        )
        g["dist"] += dist

        r = db_results.get(cell_int, {})
        m2 = r.get("m2")
        t = r.get("t") or 0.0
        ss = r.get("ss")
        # Parallel-variance combine across the cell's contribution to the r8 group,
        # weighted by t (dwell s), not n. weighted population variance = m2/t.
        if m2 is not None and t > 0 and ss is not None:
            g["m2_sum"] += m2
            g["ss2t_sum"] += ss * ss / t
            g["t"] += t
            g["ss"] += ss
            g["valid"] = True

    route_var = 0.0
    for g in r8_groups.values():
        if not g["valid"] or g["t"] <= 0 or g["dist"] <= 0:
            continue
        m2_combined = g["m2_sum"] + g["ss2t_sum"] - g["ss"] ** 2 / g["t"]
        if m2_combined <= 0:
            continue
        # Weighted population variance — no Bessel correction for time-weighted samples.
        var_ms2 = (m2_combined / g["t"]) / (3.6**2)
        mean_ms = (g["ss"] / g["t"]) / 3.6
        if mean_ms <= 0:
            continue
        route_var += (g["dist"] / mean_ms**2) ** 2 * var_ms2

    route_sigma = math.sqrt(route_var) if route_var > 0 else 0.0
    p50_speed = w_speed_sum / w_speed_den if w_speed_den else 0.0

    eta_min_s = max(eta_s - 1.96 * route_sigma, eta_s * 0.5)
    eta_max_s = eta_s + 1.96 * route_sigma

    cell_speed_map: dict[int, float] = {}
    for i, c in enumerate(ordered_cells):
        if speeds[i] is not None:
            cell_speed_map[c] = speeds[i]

    fallback_speed = max(fallback_kmh or p50_speed or 0.0, MIN_TRAVERSAL_KMH)
    eta_profile = [0.0] * len(coords)
    for i in range(len(seg_pieces) - 1, -1, -1):
        eta_profile[i] = eta_profile[i + 1] + sum(
            d / (cell_speed_map.get(c, fallback_speed) / 3.6) for c, d in seg_pieces[i]
        )

    return jsonify(
        {
            "eta_s": round(eta_s, 1),
            "eta_min_s": round(eta_min_s, 1),
            "eta_max_s": round(eta_max_s, 1),
            "p50_speed_kmh": round(p50_speed, 1),
            "cells_total": total_cells,
            "cells_matched": cells_matched,
            "cells_interpolated": cells_filled,
            "cells_jumped": cells_jumped,
            "cells_fallback": cells_fallback,
            "confidence": round(cells_matched / total_cells, 3) if total_cells else 0,
            # Share of the route's distance on cells with their own history, 0..1.
            "coverage_dist": (
                round(
                    sum(d for d, s in zip(dists, matched) if s is not None) / sum(dists),
                    3,
                )
                if sum(dists)
                else 0
            ),
            "eta_profile": [round(x, 1) for x in eta_profile],
        }
    )
