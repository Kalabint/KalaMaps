import h3
import h3_utils
from db import get_conn
from flask import Blueprint, jsonify, request
from stats import H3_RES, N_FLOOR, T4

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

# Fold from km_pruned over the route's cells: fold happens on the RAW fixtimes
# (fold-at-build — a stored hour bin cannot be folded after the fact), so every
# clock face below reads the same rows and none depends on the h3 ingest mode.
# Weight = skipped_points + 1: km_pruned is decimated, and each kept row represents
# exactly that many source fixes (their times collapse onto the kept row's fixtime —
# a <= keepalive-interval smear, acceptable at 15 s bins for corridor peaks).
# course filter: within +-90 degrees of the route bearing at that cell.
SQL_FOLD = """
WITH route_cells(pos, cell, bearing, cum_km) AS (VALUES {values})
SELECT rc.pos,
       MIN(rc.cum_km) AS cum_km,
       ({bin_expr})::int AS bin,
       SUM(COALESCE(p.skipped_points, 0) + 1)::float8 AS w
FROM   route_cells rc
JOIN   km_pruned p
           ON ST_Intersects(
                p.geom,
                ST_SetSRID(h3_cell_to_boundary((rc.cell)::h3index)::geometry, 4326))
WHERE  p.speed >= %(min_speed)s
  AND  p.course IS NOT NULL
  AND  cos(radians(p.course - rc.bearing)) > 0
GROUP  BY rc.pos, bin
"""


# km_pruned.fixtime is UTC (timestamp without time zone); day and week fold on the
# caller's local clock. Minute-of-hour needs no zone.
_LOCAL = "((p.fixtime AT TIME ZONE 'UTC') AT TIME ZONE %(tz)s)"
# kind -> (bin seconds, bins, SQL bin expression)
FOLDS = {
    "hour": (
        FOLD_BIN_S,
        3600 // FOLD_BIN_S,
        f"(EXTRACT(EPOCH FROM p.fixtime)::bigint %% 3600) / {FOLD_BIN_S}",
    ),
    "day": (900, 96, f"EXTRACT(EPOCH FROM {_LOCAL}::time)::int / 900"),
    "week": (
        3600,
        168,
        f"(EXTRACT(ISODOW FROM {_LOCAL})::int - 1) * 24 + EXTRACT(HOUR FROM {_LOCAL})::int",
    ),
}


# Speed x distance: merge the per-hour x per-direction tdigests of each cell
# (t-digest merge is distribution-safe; folding is not, the tdfold finding). No
# time filter by default; hour_of_day is an optional slice. t_digest_state IS NULL
# rows carry no distribution and are excluded, same as the POC.
#
# Keyed by cell rather than by position in one request. A (cell, direction bin
# pair) answer does not depend on the route that asked for it, so it is the same
# answer next time and a client can keep it. `pos` could not do that job: it is an
# index into one request's unroll and means nothing to the next request.
SQL_CELL_STATS = """
WITH want(cell, dbin_a, dbin_b) AS (VALUES {values}),
agg AS (
    SELECT w.cell, w.dbin_a, w.dbin_b,
           SUM(s.n)::bigint  AS n,
           SUM(s.t)          AS t,
           tdigest(s.t_digest_state) AS td
    FROM   want w
    JOIN   km_h3_agg s
               ON  s.h3_index      = w.cell
               AND s.direction_bin IN (w.dbin_a, w.dbin_b)
               {hour_clause}
    WHERE  s.t_digest_state IS NOT NULL
    GROUP  BY w.cell, w.dbin_a, w.dbin_b
    HAVING SUM(s.n) >= {n_floor}
)
SELECT cell, dbin_a, dbin_b, n, t,
       (SELECT tdigest_percentile_of(td2, %s::double precision[])
          FROM (VALUES (td)) v(td2)) AS cdf
FROM   agg
"""

# Below N_FLOOR in its own cell, a position is read from its six ring-1
# neighbours in the same direction pair: /api/query's grid_disk tiers 5 and 6
# (stats.py), floor T4.
SQL_NEIGHBOUR_STATS = """
WITH want(cell, member, dbin_a, dbin_b) AS (VALUES {values}),
agg AS (
    SELECT w.cell, w.dbin_a, w.dbin_b,
           SUM(s.n)::bigint  AS n,
           SUM(s.t)          AS t,
           tdigest(s.t_digest_state) AS td
    FROM   want w
    JOIN   km_h3_agg s
               ON  s.h3_index      = w.member
               AND s.direction_bin IN (w.dbin_a, w.dbin_b)
               {hour_clause}
    WHERE  s.t_digest_state IS NOT NULL
    GROUP  BY w.cell, w.dbin_a, w.dbin_b
    HAVING SUM(s.n) >= {n_floor}
)
SELECT cell, dbin_a, dbin_b, n, t,
       (SELECT tdigest_percentile_of(td2, %s::double precision[])
          FROM (VALUES (td)) v(td2)) AS cdf
FROM   agg
"""


def cell_key(cell, dbin_a, dbin_b):
    """The cache key. Direction is part of it: the JOIN above filters on
    direction_bin, so the same cell northbound and southbound are two answers."""
    return f"{cell}:{dbin_a}:{dbin_b}"


def parse_cell_key(k):
    """'cell:dbin_a:dbin_b' -> three ints.

    int() is also the injection guard: the parts go into a SQL VALUES literal by
    f-string, same as unroll_route's cells, and anything that is not an integer
    raises here instead of reaching the database.
    """
    cell, dbin_a, dbin_b = str(k).split(":")
    return int(cell), int(dbin_a), int(dbin_b)


def parse_hour(body):
    """Optional hour-of-day slice -> (hour, error response)."""
    hour = body.get("hour")
    if hour is None:
        return None, None
    try:
        hour = int(hour)
    except (TypeError, ValueError):
        return None, (jsonify({"error": "hour must be an integer 0-23"}), 400)
    if not 0 <= hour <= 23:
        return None, (jsonify({"error": "hour must be an integer 0-23"}), 400)
    return hour, None


def cell_speed_stats(keys, hour=None):
    """Speed distributions for (cell, dbin_a, dbin_b) triples.

    The single database half of this module: /route-stats, /cell-stats and
    anything else needing a distribution goes through here, so the t-digest merge
    and the N_FLOOR cut are written once. A key short in its own cell is read
    from its neighbours (SQL_NEIGHBOUR_STATS) and comes back with pooled=True.
    Keys absent from the result are short in both, which is an answer in itself
    and worth caching.
    """
    if not keys:
        return {}
    hour_clause = "AND s.hour_of_day = %s" if hour is not None else ""
    params = [hour, SPEED_EDGES] if hour is not None else [SPEED_EDGES]
    values = ",\n    ".join(
        f"({cell}::bigint, {da}::smallint, {db}::smallint)" for cell, da, db in keys
    )
    sql = SQL_CELL_STATS.format(values=values, hour_clause=hour_clause, n_floor=N_FLOOR)
    out = {}
    with get_conn() as conn:
        cur = conn.cursor()
        try:
            cur.execute(sql, params)
            for c, a, b, n, t, cdf in cur.fetchall():
                out[cell_key(c, a, b)] = {"n": n, "t": t, "cdf": cdf}
            short = [k for k in keys if cell_key(*k) not in out]
            if short:
                values = ",\n    ".join(
                    f"({cell}::bigint, {m}::bigint, {da}::smallint, {db}::smallint)"
                    for cell, da, db in short
                    for m in h3_utils.neighbor_ints(format(cell, "x"))
                )
                cur.execute(
                    SQL_NEIGHBOUR_STATS.format(values=values, hour_clause=hour_clause, n_floor=T4),
                    params,
                )
                for c, a, b, n, t, cdf in cur.fetchall():
                    out[cell_key(c, a, b)] = {"n": n, "t": t, "cdf": cdf, "pooled": True}
        finally:
            cur.close()
    return out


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


def unroll_capped(coords, mode):
    """Polyline -> ordered distinct cells, or an error response.

    Shared by /route-stats and /route-cells so the cap and its message are
    written once.
    """
    cells = unroll_route(coords)
    if not cells:
        return None, (jsonify({"error": "Route too short"}), 400)
    cap = MAX_FOLD_CELLS if mode == "fold" else MAX_SPEED_CELLS
    if len(cells) > cap:
        return None, (
            jsonify({"error": f"Route spans {len(cells)} cells; the {mode} mode caps at {cap}"}),
            400,
        )
    return cells, None


@bp_route_stats.route("/route-stats", methods=["POST"])
def route_stats():
    body = request.get_json(force=True, silent=True) or {}
    coords = body.get("coords")
    mode = body.get("mode", "speed")
    if not coords or len(coords) < 2:
        return jsonify({"error": "coords must be a list of at least 2 [lon, lat] pairs"}), 400
    if mode not in ("speed", "fold"):
        return jsonify({"error": "mode must be 'speed' or 'fold'"}), 400

    hour, err = parse_hour(body)
    if err:
        return err
    fold = body.get("fold", "hour")
    if fold not in FOLDS:
        return jsonify({"error": "fold must be 'hour', 'day' or 'week'"}), 400
    tz = str(body.get("tz") or "UTC")

    cells, err = unroll_capped(coords, mode)
    if err:
        return err

    if mode == "speed":
        stats = cell_speed_stats([(c, da, db) for _p, c, da, db, _b, _km in cells], hour)
        priced = []
        for pos, cell, da, db, _b, km in cells:
            s = stats.get(cell_key(cell, da, db))
            if s is None:
                continue
            # float(f"{:.4f}") is exactly what the old SQL literal did to cum_km
            # before Postgres read it back, so cum_km is unchanged to the bit.
            #
            # Measured against a captured 355-cell response: pos, cum_km, n and
            # every cdf are identical; `t` moves in its last 1-2 ULPs on 188 of
            # 355 rows, because SUM(s.t) is a float sum and the GROUP BY now
            # regroups by cell rather than by pos, so the additions happen in a
            # different order. n is bigint and therefore exact.
            #
            # `t` is SpeedPositionRow.t client-side. Three searches, run
            # over kalaMaps_webservice/{src,tests} (*.ts, *.svelte,
            # *.js), which is every tree that can hold a consumer:
            #   grep -rnE '\.t([^a-zA-Z0-9_]|$)' src tests
            #   grep -rnE "\[.t.\]" src tests
            #   grep -nE "\{[^}]*\bt\b[^}]*\}" <the 5 files naming SpeedPositionRow>
            # Hits: h3-cells SQL text, a lambda parameter in settings/services,
            # cellInspector's own bins, FlyByPanel's animation timestamps, and
            # flyby.test.ts writing `t: n * 3` into a fixture without asserting
            # on it. None of them is a read of this field.
            priced.append({"pos": pos, "cum_km": float(f"{km / 1000.0:.4f}"), **s})
        return jsonify(
            {
                "mode": "speed",
                "edges": SPEED_EDGES,
                "n_floor": N_FLOOR,
                "cells_total": len(cells),
                "cells_matched": len(priced),
                "positions": priced,
            }
        )

    # mode == "fold"
    values = ",\n    ".join(
        f"({pos}::int, {cell}::bigint, {b:.1f}::float8, {km / 1000.0:.4f}::float8)"
        for pos, cell, _da, _db, b, km in cells
    )
    bin_s, n_bins, bin_expr = FOLDS[fold]
    sql = SQL_FOLD.format(values=values, bin_expr=bin_expr)
    with get_conn() as conn:
        cur = conn.cursor()
        try:
            if fold != "hour":
                cur.execute("SELECT 1 FROM pg_timezone_names WHERE name = %s", [tz])
                if cur.fetchone() is None:
                    return jsonify({"error": f"unknown time zone {tz!r}"}), 400
            cur.execute(sql, {"min_speed": FOLD_MIN_KMH / KNOTS_TO_KMH, "tz": tz})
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
            "fold": fold,
            "tz": tz if fold != "hour" else None,
            "bin_s": bin_s,
            "n_bins": n_bins,
            "min_kmh": FOLD_MIN_KMH,
            "cells_total": len(cells),
            "cells_matched": len(positions),
            "positions": sorted(positions.values(), key=lambda p: p["pos"]),
        }
    )


@bp_route_stats.route("/route-cells", methods=["POST"])
def route_cells():
    """The geometry half of /route-stats: a polyline in, ordered cells out, no DB.

    Measured on a 6 km trail (188 coords, 355 cells): 4.3 ms here against ~86 ms
    for the distribution read. A caller that keeps distributions by key can
    therefore ask this on every rebuild and pay only for what it does not hold.
    """
    body = request.get_json(force=True, silent=True) or {}
    coords = body.get("coords")
    if not coords or len(coords) < 2:
        return jsonify({"error": "coords must be a list of at least 2 [lon, lat] pairs"}), 400

    cells, err = unroll_capped(coords, "speed")
    if err:
        return err

    return jsonify(
        {
            "cells_total": len(cells),
            "positions": [
                {
                    "pos": pos,
                    "cum_km": float(f"{km / 1000.0:.4f}"),
                    "key": cell_key(cell, da, db),
                }
                for pos, cell, da, db, _b, km in cells
            ],
        }
    )


@bp_route_stats.route("/cell-stats", methods=["POST"])
def cell_stats():
    """The distribution half: keys in, distributions out, no geometry.

    The answer for a key does not depend on who asked, so it stays valid for as
    long as the caller wants to hold it. Keys the aggregate cannot answer are
    absent from `stats`: that is the N_FLOOR cut, and it is worth holding too,
    otherwise the same misses are re-asked on every rebuild.
    """
    body = request.get_json(force=True, silent=True) or {}
    keys = body.get("keys")
    if not isinstance(keys, list) or not keys:
        return jsonify({"error": "keys must be a non-empty list of 'cell:dbin_a:dbin_b'"}), 400
    if len(keys) > MAX_SPEED_CELLS:
        return jsonify({"error": f"{len(keys)} keys requested; caps at {MAX_SPEED_CELLS}"}), 400

    hour, err = parse_hour(body)
    if err:
        return err

    try:
        triples = [parse_cell_key(k) for k in keys]
    except ValueError:
        return jsonify({"error": "keys must be 'cell:dbin_a:dbin_b' with integer parts"}), 400

    stats = cell_speed_stats(triples, hour)
    return jsonify(
        {
            "edges": SPEED_EDGES,
            "n_floor": N_FLOOR,
            "requested": len(triples),
            "matched": len(stats),
            "stats": stats,
        }
    )
