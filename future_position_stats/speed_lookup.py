# Runtime is python:3.9 (Dockerfile): `int | None` in a signature raises at def time there.
from __future__ import annotations

from statistics import median

import h3
import h3.api.basic_int as h3_int
import h3_utils

# Gates are on n (fix count, unchanged across the n+t weighting rework). Means and cv²
# divide by t (Σ Δt dwell seconds), since sum_speed is now Σ speed·Δt — a fix-rate-independent
# time-average. Weighted population variance = m2/t, so cv² = m2·t / sum_speed².
_FILL_MIN_OBS_R10 = 5
_FILL_MIN_OBS_DIR_R10 = 3  # per direction bin — naturally sparser than all-dir
_FILL_MIN_OBS_R8 = 50
_FILL_MAX_SPEED = 400.0

_SQL_FILL_R10 = """
SELECT cell,
       sum_speed / NULLIF(t, 0)                                  AS spd,
       (m2 * t) / NULLIF(sum_speed * sum_speed, 0)               AS cv2
FROM   km_h3_agg_all
WHERE  resolution = 10
  AND  cell = ANY(%s)
  AND  n >= %s
  AND  sum_speed > 0
  AND  sum_speed / NULLIF(t, 0) <= %s
"""

_SQL_FILL_R8 = """
SELECT cell,
       sum_speed / NULLIF(t, 0) AS spd
FROM   km_h3_agg_all
WHERE  resolution = 8
  AND  cell = ANY(%s)
  AND  n >= %s
  AND  sum_speed > 0
  AND  sum_speed / NULLIF(t, 0) <= %s
"""

# The by_dir PK is (resolution, direction_bin, cell). PG17 has no btree skip scan; listing
# all 12 bins lets the index drive on all three columns.
_SQL_FILL_DIR_R10 = """
SELECT direction_bin, cell, n, sum_speed, t
FROM   km_h3_agg_by_dir
WHERE  resolution = 10
  AND  direction_bin = ANY(ARRAY[0,1,2,3,4,5,6,7,8,9,10,11]::smallint[])
  AND  cell = ANY(%s)
  AND  n >= %s
  AND  sum_speed > 0
  AND  sum_speed / NULLIF(t, 0) <= %s
"""

_SQL_TOUCHED_R10 = """
SELECT cell
FROM   km_h3_agg_all
WHERE  resolution = 10
  AND  cell = ANY(%s)
  AND  n >= 1
"""


# Longest run of missing route cells _gap_fill interpolates across. Route cells are deduped
# res-12 cells, about 40 m of road each.
MAX_FILL_RUN = 25


def _gap_fill(values: list, max_run: int | None = None) -> list:
    """Linear-interpolate runs of None that sit between two known values.

    Runs longer than ``max_run`` are left None for the caller's own fallback, as are
    leading and trailing runs. Both endpoints are read from ``values``, so a run is a
    straight line between its neighbours.
    """
    result = list(values)
    n = len(result)
    i = 0
    while i < n:
        if result[i] is not None:
            i += 1
            continue
        j = i
        while j < n and values[j] is None:
            j += 1
        prev = values[i - 1] if i > 0 else None
        nxt = values[j] if j < n else None
        run = j - i
        if prev is not None and nxt is not None and (max_run is None or run <= max_run):
            step = (nxt - prev) / (run + 1)
            for k in range(run):
                result[i + k] = prev + step * (k + 1)
        i = j
    return result


# Where positions are lost for a kilometre and more (a tunnel) the cells hold nothing;
# km_h3_jumps (ingestor.sql) holds what the earlier passes took.
# A pass is through this hole when its ends lie this near the hole's: trackers lose and find
# their position some hundred metres apart.
JUMP_NEAR_M = 500.0
JUMP_HOUR_MIN = 5  # passes in the hour of the day before they are taken alone
# A hole of a route shorter than this is left to interpolation.
JUMP_MIN_HOLE_M = 500.0


def jump_over(cur, start, end=None, heading=None, hour=None, length=None):
    """The earlier passes through a stretch without positions -> ((lat, lon) of the exit, their
    speeds in km/h, sorted), or None.

    start and end are (lat, lon) of the last place before the hole and the first after it.
    Without end (a walk ahead) the passes entering at start and leaving ahead of heading are
    taken, those of the commonest exit. hour: the UTC hour of the day whose passes are taken
    alone when there are enough of them. length: the hole's own metres along a route.
    """
    # the exits, as the ranges of res-12 ids under coarse cells: about 1 km around the known
    # end, else about 30 km around the start
    res, ring = (8, 1) if end else (5, 2)
    params = []
    for tile in h3.grid_disk(h3.latlng_to_cell(*(end or start), res), ring):
        params += h3_utils.child_range(tile, 12)
    ranges = " OR ".join(["cell BETWEEN %s AND %s"] * (len(params) // 2))
    cur.execute(
        "SELECT from_cell, cell, metres / seconds * 3.6, EXTRACT(HOUR FROM t)::int, metres "
        f"FROM km_h3_jumps WHERE seconds > 0 AND ({ranges})",
        params,
    )
    passes = []
    for from_cell, cell, kmh, at, metres in cur.fetchall():
        # a much longer way round between the same ends (over the hill) is not what was jumped
        if length and abs(length - metres) > metres / 3:
            continue
        a, z = h3_int.cell_to_latlng(from_cell), h3_int.cell_to_latlng(cell)
        if h3_utils.haversine_m(a[1], a[0], start[1], start[0]) > JUMP_NEAR_M:
            continue
        if end:
            if h3_utils.haversine_m(z[1], z[0], end[1], end[0]) > JUMP_NEAR_M:
                continue
        elif h3_utils.circ_diff(h3_utils.bearing(*start, *z), heading) > 90:
            continue
        passes.append((z, float(kmh), at, h3_int.cell_to_parent(cell, 8)))
    if not passes:
        return None
    if not end:
        groups = {}
        for p in passes:
            groups.setdefault(p[3], []).append(p)
        passes = max(groups.values(), key=len)
    same = [p for p in passes if p[2] == hour]
    if len(same) >= JUMP_HOUR_MIN:
        passes = same
    exit_at = (median(p[0][0] for p in passes), median(p[0][1] for p in passes))
    return exit_at, sorted(p[1] for p in passes)


def jumped_runs(cur, cells, known, hour=None):
    """Of a route's res-12 cells (ints, in route order), the runs without speed (known[i] false)
    that earlier passes jumped: [(first, end, their speeds in km/h)]. A run at either end of
    the route has one side only and is left alone."""
    out = []
    i = 0
    while i < len(cells):
        if known[i]:
            i += 1
            continue
        j = i
        while j < len(cells) and not known[j]:
            j += 1
        if i > 0 and j < len(cells):
            a, b = h3_int.cell_to_latlng(cells[i - 1]), h3_int.cell_to_latlng(cells[j])
            if h3_utils.haversine_m(a[1], a[0], b[1], b[0]) >= JUMP_MIN_HOLE_M:
                way = [h3_int.cell_to_latlng(c) for c in cells[i - 1 : j + 1]]
                length = sum(h3_utils.haversine_m(*p[::-1], *q[::-1]) for p, q in zip(way, way[1:]))
                hit = jump_over(cur, a, b, hour=hour, length=length)
                if hit:
                    out.append((i, j, hit[1]))
        i = j
    return out


def _speeds_for_cells(cells: list, conn) -> dict[str, tuple[float, float]]:
    """Return {cell_str: (speed_kmh, cv2)} for passable cells.

    cv2 is the coefficient of variation squared (variance / mean²), used
    to apply a Jensen's-inequality correction in the flood fill.  Falls back
    to cv2=0 for cells resolved via the r8 fallback (no per-cell variance).
    """
    if not cells:
        return {}

    cur = conn.cursor()
    result: dict[str, tuple[float, float]] = {}
    remaining = list(cells)

    int_to_str = {int(c, 16): c for c in remaining}
    cur.execute(_SQL_FILL_R10, (list(int_to_str.keys()), _FILL_MIN_OBS_R10, _FILL_MAX_SPEED))
    for cell_int, spd, cv2 in cur.fetchall():
        if spd is not None and cell_int in int_to_str:
            result[int_to_str[cell_int]] = (float(spd), float(cv2 or 0.0))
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
                        result[child] = (spd, 0.0)  # no per-cell variance at r8

    cur.close()
    return result


def _dir_speeds_for_cells(cells: list, conn) -> dict[str, dict[int, tuple[int, float, float]]]:
    """Return {cell_str: {direction_bin: (n, sum_speed, t)}} for all qualifying bins.

    Returns raw (n, sum_speed, t) so the caller can combine the primary and secondary
    bearing bin (sum each, then divide sum_speed by total t for the time-weighted
    mean km/h) to handle courses near bin boundaries — same as route-eta.
    """
    if not cells:
        return {}
    int_to_str = {int(c, 16): c for c in cells}
    cur = conn.cursor()
    cur.execute(
        _SQL_FILL_DIR_R10, (list(int_to_str.keys()), _FILL_MIN_OBS_DIR_R10, _FILL_MAX_SPEED)
    )
    result: dict[str, dict[int, tuple[int, float, float]]] = {}
    for dir_bin, cell_int, n, sum_speed, t in cur.fetchall():
        if n and cell_int in int_to_str:
            result.setdefault(int_to_str[cell_int], {})[int(dir_bin)] = (
                int(n),
                float(sum_speed),
                float(t),
            )
    cur.close()
    return result
