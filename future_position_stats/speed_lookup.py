import h3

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
