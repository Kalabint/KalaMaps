import h3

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

_SQL_FILL_DIR_R10 = """
SELECT direction_bin, cell, n, sum_speed, t
FROM   km_h3_agg_by_dir
WHERE  resolution = 10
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


def _gap_fill(values: list) -> list:
    result = list(values)
    for i, v in enumerate(result):
        if v is None:
            prev = next((result[j] for j in range(i - 1, -1, -1) if result[j] is not None), None)
            nxt = next(
                (result[j] for j in range(i + 1, len(result)) if result[j] is not None), None
            )
            if prev is not None and nxt is not None:
                result[i] = (prev + nxt) / 2
            elif prev is not None:
                result[i] = prev
            elif nxt is not None:
                result[i] = nxt
    return result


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
