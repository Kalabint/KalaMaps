import h3
import h3_utils
from db import get_conn
from flask import Blueprint, jsonify, request
from stats import H3_RES, N_FLOOR

bp_route_stats = Blueprint("bp_route_stats", __name__)

# CDF probe points (km/h) for the speed x distance mode. 2 km/h buckets to 190,
# matching the viz_route_dist POC's SPEED_EDGES.
SPEED_EDGES = [float(v) for v in range(0, 192, 2)]

FOLD_BIN_S = 15  # minute-of-hour fold: 240 x 15 s bins over the 0-3600 s clock face
FOLD_MIN_KMH = 5.0  # moving-only floor for the fold (km_pruned.speed is KNOTS)
KNOTS_TO_KMH = 1.852

# The fold joins km_pruned per cell polygon (gist geom probes). Measured
# on a running instance: 2576 cells -> 668 ms (~0.26 ms/cell), speed mode
# 3029 cells -> 482 ms. Caps sized from those measurements (~8000 fold cells is a
# ~150 km route); they bound one request's index-probe count, not a known cliff.
MAX_FOLD_CELLS = 8000
MAX_SPEED_CELLS = 20000

# Speed x distance along the route: merge the per-hour x per-direction tdigests of
# each position's cell (t-digest merge is distribution-safe; folding is not).
# No time filter by default; hour_of_day is an optional slice.
# t_digest_state IS NULL rows carry no distribution — excluded.
SQL_SPEED = """
WITH route_cells(pos, cell, dbin_a, dbin_b, cum_km) AS (VALUES {values}),
agg AS (
    SELECT rc.pos,
           MIN(rc.cum_km)    AS cum_km,
           SUM(s.n)::bigint  AS n,
           SUM(s.t)          AS t,
           tdigest(s.t_digest_state) AS td
    FROM   route_cells rc
    JOIN   km_h3_agg s
               ON  s.h3_index      = rc.cell
               AND s.direction_bin IN (rc.dbin_a, rc.dbin_b)
               {hour_clause}
    WHERE  s.t_digest_state IS NOT NULL
    GROUP  BY rc.pos
    HAVING SUM(s.n) >= {n_floor}
)
SELECT pos, cum_km, n, t,
       (SELECT tdigest_percentile_of(td2, %s::double precision[])
          FROM (VALUES (td)) v(td2)) AS cdf
FROM   agg
ORDER  BY pos
"""

# Minute-of-hour fold from km_pruned over the route's cells: fold happens on the RAW
# fixtimes (fold-at-build — a stored hour bin cannot be folded after the fact).
# Weight = skipped_points + 1: km_pruned is decimated, and each kept row represents
# exactly that many source fixes (their times collapse onto the kept row's fixtime —
# a <= keepalive-interval smear, acceptable at 15 s bins for corridor peaks).
# course filter: within +-90 degrees of the route bearing at that cell.
SQL_FOLD = """
WITH route_cells(pos, cell, bearing, cum_km) AS (VALUES {values})
SELECT rc.pos,
       MIN(rc.cum_km) AS cum_km,
       ((EXTRACT(EPOCH FROM p.fixtime)::bigint %% 3600) / {bin_s})::int AS bin,
       SUM(COALESCE(p.skipped_points, 0) + 1)::float8 AS w
FROM   route_cells rc
JOIN   km_pruned p
           ON ST_Intersects(
                p.geom,
                ST_SetSRID(h3_cell_to_boundary((rc.cell)::h3index)::geometry, 4326))
WHERE  p.speed >= %s
  AND  p.course IS NOT NULL
  AND  cos(radians(p.course - rc.bearing)) > 0
GROUP  BY rc.pos, bin
"""


def unroll_route(coords):
    """OSRM geometry -> ordered route positions.

    Returns [(pos, cell_int, dbin_a, dbin_b, bearing, cum_km)], one entry per
    DISTINCT cell at its first entry point along the route. Consecutive vertices
    further apart than one cell are bridged with h3.grid_path_cells so the
    sequence has no gaps (the POC's fill; route-eta samples vertices only).
    Segment distance is apportioned equally over the segment's path cells.
    """
    out = []
    seen = {}
    cum_m = 0.0
    for i in range(len(coords) - 1):
        lon1, lat1 = coords[i]
        lon2, lat2 = coords[i + 1]
        d = h3_utils.haversine_m(lon1, lat1, lon2, lat2)
        if d < 0.1:
            continue
        b = h3_utils.bearing(lat1, lon1, lat2, lon2)
        c1 = h3.latlng_to_cell(lat1, lon1, H3_RES)
        c2 = h3.latlng_to_cell(lat2, lon2, H3_RES)
        path = h3.grid_path_cells(c1, c2) if c1 != c2 else [c1]
        step = d / len(path)
        for j, cell_str in enumerate(path):
            cell_int = int(cell_str, 16)
            if cell_int not in seen:
                dbin_a, dbin_b = h3_utils.bin_pair(b, h3_utils.cell_bin_centers(cell_str))
                seen[cell_int] = True
                out.append((len(out), cell_int, dbin_a, dbin_b, b, cum_m + j * step))
        cum_m += d
    return out


@bp_route_stats.route("/route-stats", methods=["POST"])
def route_stats():
    body = request.get_json(force=True, silent=True) or {}
    coords = body.get("coords")
    mode = body.get("mode", "speed")
    if not coords or len(coords) < 2:
        return jsonify({"error": "coords must be a list of at least 2 [lon, lat] pairs"}), 400
    if mode not in ("speed", "fold"):
        return jsonify({"error": "mode must be 'speed' or 'fold'"}), 400

    hour = body.get("hour")
    if hour is not None:
        try:
            hour = int(hour)
        except (TypeError, ValueError):
            return jsonify({"error": "hour must be an integer 0-23"}), 400
        if not 0 <= hour <= 23:
            return jsonify({"error": "hour must be an integer 0-23"}), 400

    cells = unroll_route(coords)
    if not cells:
        return jsonify({"error": "Route too short"}), 400
    cap = MAX_FOLD_CELLS if mode == "fold" else MAX_SPEED_CELLS
    if len(cells) > cap:
        return jsonify(
            {"error": f"Route spans {len(cells)} cells; the {mode} mode caps at {cap}"}
        ), 400

    if mode == "speed":
        values = ",\n    ".join(
            f"({pos}::int, {cell}::bigint, {da}::smallint, {db}::smallint, {km / 1000.0:.4f}::float8)"
            for pos, cell, da, db, _b, km in cells
        )
        hour_clause = "AND s.hour_of_day = %s" if hour is not None else ""
        sql = SQL_SPEED.format(values=values, hour_clause=hour_clause, n_floor=N_FLOOR)
        params = [hour, SPEED_EDGES] if hour is not None else [SPEED_EDGES]
        with get_conn() as conn:
            cur = conn.cursor()
            try:
                cur.execute(sql, params)
                rows = cur.fetchall()
            finally:
                cur.close()
        return jsonify(
            {
                "mode": "speed",
                "edges": SPEED_EDGES,
                "n_floor": N_FLOOR,
                "cells_total": len(cells),
                "cells_matched": len(rows),
                "positions": [
                    {"pos": pos, "cum_km": cum_km, "n": n, "t": t, "cdf": cdf}
                    for pos, cum_km, n, t, cdf in rows
                ],
            }
        )

    # mode == "fold"
    values = ",\n    ".join(
        f"({pos}::int, {cell}::bigint, {b:.1f}::float8, {km / 1000.0:.4f}::float8)"
        for pos, cell, _da, _db, b, km in cells
    )
    sql = SQL_FOLD.format(values=values, bin_s=FOLD_BIN_S)
    with get_conn() as conn:
        cur = conn.cursor()
        try:
            cur.execute(sql, [FOLD_MIN_KMH / KNOTS_TO_KMH])
            rows = cur.fetchall()
        finally:
            cur.close()

    positions: dict[int, dict] = {}
    for pos, cum_km, bin_idx, w in rows:
        p = positions.setdefault(pos, {"pos": pos, "cum_km": cum_km, "w": 0.0, "bins": {}})
        p["w"] += w
        p["bins"][str(bin_idx)] = w
    return jsonify(
        {
            "mode": "fold",
            "bin_s": FOLD_BIN_S,
            "n_bins": 3600 // FOLD_BIN_S,
            "min_kmh": FOLD_MIN_KMH,
            "cells_total": len(cells),
            "cells_matched": len(positions),
            "positions": sorted(positions.values(), key=lambda p: p["pos"]),
        }
    )
