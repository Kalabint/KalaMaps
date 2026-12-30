import math

H3_RES = 12

T1 = 25
T2 = 30
T3 = 25
T4 = 10

N_FLOOR = 10

TIME_STEP_S = 10
MAX_STEPS = 24

TIER_LABELS = {
    1: "hour_of_week",
    2: "hour_of_day",
    3: "all_time",
    4: "grid_disk/hour_of_week",
    5: "grid_disk/hour_of_day",
    6: "grid_disk/all_time",
}

# n stays the gate (fix count); means and stddev divide by t (Σ Δt). m2 (Δt-weighted sum
# of squared deviations) merges across cells via the parallel-variance combine weighted by
# t — not n: SUM(m2) + SUM(ss²/t) − SUM(ss)²/SUM(t).
_AGG = (
    "SUM(n)::bigint AS n, "
    "SUM(t) AS t, "
    "SUM(sum_speed) AS sum_speed, "
    "SUM(m2) + SUM(sum_speed * sum_speed / NULLIF(t, 0))"
    " - SUM(sum_speed)^2 / NULLIF(SUM(t), 0) AS m2, "
    "SUM(sum_cos) AS sum_cos, "
    "SUM(sum_sin) AS sum_sin, "
    "tdigest(t_digest_state) AS td"
)

_PCTS = (
    "(SELECT tdigest_percentile(t_d, ARRAY[0.05,0.25,0.50,0.75,0.95])"
    " FROM (VALUES (td)) v(t_d)) AS percentiles"
)


# km_h3_stats is the only place with the 168-bin time_bin and the per-(server,device) split,
# so the tier 1 / tier 4 sub-queries (time_bin filter) fire in heavy only; in light they are
# replaced with empty SELECTs of the right column shape. The dashboard then naturally degrades
# to tier 2 / tier 5 (hour_of_day) as the most refined tier available. See _AGG_TBL below.
def _filter_week_hour(mode: str, col_h3: str, val_h3: str, time_bin_param: str, dir_pair: str):
    """tier 1/4: filter by time_bin (week-hour). Heavy only; light returns 0 rows."""
    if mode == "heavy":
        return f"WHERE {col_h3} = {val_h3} AND time_bin = {time_bin_param} {dir_pair}"
    return "WHERE FALSE"


def _empty_row_a():
    """A no-row, schema-matching SELECT for skipped tiers in light — keeps the UNION valid."""
    return (
        "SELECT NULL::text AS cid, NULL::smallint AS tier, "
        "NULL::bigint AS n, NULL::float8 AS t, NULL::float8 AS sum_speed, "
        "NULL::float8 AS m2, NULL::float8 AS sum_cos, NULL::float8 AS sum_sin, "
        "NULL::tdigest AS td WHERE FALSE"
    )


def _empty_row_b():
    return (
        "SELECT NULL::smallint AS tier, "
        "NULL::bigint AS n, NULL::float8 AS t, NULL::float8 AS sum_speed, "
        "NULL::float8 AS m2, NULL::float8 AS sum_cos, NULL::float8 AS sum_sin, "
        "NULL::tdigest AS td WHERE FALSE"
    )


def _empty_row_c():
    return (
        "SELECT NULL::smallint AS direction_bin, NULL::smallint AS tier, "
        "NULL::bigint AS n, NULL::float8 AS t, NULL::float8 AS sum_speed, "
        "NULL::float8 AS m2, NULL::float8 AS sum_cos, NULL::float8 AS sum_sin, "
        "NULL::tdigest AS td WHERE FALSE"
    )


# A bin id names a direction only within its own cell (km_dir_bins), so the neighbour tiers read
# each neighbour's rows in the centre cell's bins: a neighbour bin goes to the centre cell's bin
# that holds its centre (km_dir_map), as cbin. Parameters: the neighbour cells, the centre cell.
def _nbr_rows(tbl: str, where: str = "") -> str:
    return (
        f"(SELECT x.*, m.other_bin AS cbin FROM {tbl} x JOIN ("
        "SELECT c, mm.bin, mm.other_bin FROM unnest(%s::bigint[]) c, "
        "LATERAL km_dir_map(c::h3index, %s::bigint::h3index) mm) m "
        f"ON x.h3_index = m.c AND x.direction_bin = m.bin{where}) nb"
    )


# Tier source split: the week-hour tiers (1 hour_of_week, 4 grid_disk/hour_of_week) need
# time_bin[168] and the per-(server,device) split, so they read the fine head km_h3_stats
# and fire in heavy only; light replaces their sub-queries with the empty-row SELECTs above
# and the dashboard degrades to hour-of-day. Every other tier (2 hour_of_day, 3 all_time,
# 5 grid_disk/hour_of_day, 6 grid_disk/all_time) needs no week-hour grain, so it reads the
# device/server-blind km_h3_agg in BOTH modes: heavy derives km_h3_agg from the fine head
# every tick, so the population is the same and results differ only by floating-point
# rounding and tdigest merge order.
_AGG_TBL = "km_h3_agg"
_FINE_TBL = "km_h3_stats"
_HOUR_COL = "hour_of_day"

# km_h3_stats' only index leads with server_id, and PostgreSQL 17 cannot skip a leading column:
# a read by h3_index alone walks the whole index in every sub-query. So each
# fine-head read also names every server_id in the table. The CTE finds them with one index probe
# per server, from the table itself, so no server's rows can go missing.
_SERVERS_CTE = """servers(id) AS (
    SELECT min(server_id) FROM km_h3_stats
  UNION ALL
    SELECT (SELECT min(server_id) FROM km_h3_stats WHERE server_id > s.id)
    FROM servers s WHERE s.id IS NOT NULL
)"""
_ALL_SERVERS = "server_id = ANY(ARRAY(SELECT id FROM servers WHERE id IS NOT NULL))"


def _with(mode: str) -> str:
    return f"WITH RECURSIVE {_SERVERS_CTE}," if mode == "heavy" else "WITH"


def sql_mode_a(mode: str) -> str:
    """Two-cell (cur, nxt) directional 6-tier query. In light, tiers 1 and 4 are no-ops."""
    # Tier 1 (time_bin filter, dir pair, single cell)
    if mode == "heavy":
        t1_cur = (
            f"SELECT 'cur'::text AS cid, 1::smallint AS tier, {_AGG} "
            f"FROM {_FINE_TBL} WHERE {_ALL_SERVERS} AND h3_index = %s AND time_bin = %s "
            f"AND direction_bin IN (%s, %s) "
            f"HAVING SUM(n) >= {T1}"
        )
        t1_nxt = (
            f"SELECT 'nxt'::text, 1, {_AGG} "
            f"FROM {_FINE_TBL} WHERE {_ALL_SERVERS} AND h3_index = %s AND time_bin = %s "
            f"AND direction_bin IN (%s, %s) "
            f"HAVING SUM(n) >= {T1}"
        )
        # Tier 4 (time_bin filter, grid_disk neighbours)
        t4_cur = (
            f"SELECT 'cur', 4, {_AGG} "
            f"FROM {_nbr_rows(_FINE_TBL, f' AND x.{_ALL_SERVERS}')} WHERE time_bin = %s AND cbin IN (%s, %s) "
            f"HAVING SUM(n) >= {T4}"
        )
        t4_nxt = (
            f"SELECT 'nxt', 4, {_AGG} "
            f"FROM {_nbr_rows(_FINE_TBL, f' AND x.{_ALL_SERVERS}')} WHERE time_bin = %s AND cbin IN (%s, %s) "
            f"HAVING SUM(n) >= {T4}"
        )
    else:
        # Light: parameters still consumed (the caller's tuple shape is fixed), but the
        # tier produces no rows. Use a sub-select that takes the same number of params.
        t1_cur = f"SELECT cid, tier, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_a()}) e_t1_cur WHERE (%s, %s, %s, %s) IS NOT NULL OR true"
        t1_nxt = f"SELECT cid, tier, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_a()}) e_t1_nxt WHERE (%s, %s, %s, %s) IS NOT NULL OR true"
        t4_cur = f"SELECT cid, tier, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_a()}) e_t4_cur WHERE (%s, %s, %s, %s, %s) IS NOT NULL OR true"
        t4_nxt = f"SELECT cid, tier, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_a()}) e_t4_nxt WHERE (%s, %s, %s, %s, %s) IS NOT NULL OR true"

    return f"""
{_with(mode)} tiers AS (
    {t1_cur}
  UNION ALL
    SELECT 'cur', 2, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s AND {_HOUR_COL} = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 'cur', 3, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T3}
  UNION ALL
    {t4_cur}
  UNION ALL
    SELECT 'cur', 5, {_AGG}
      FROM {_nbr_rows(_AGG_TBL)} WHERE {_HOUR_COL} = %s AND cbin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'cur', 6, {_AGG}
      FROM {_nbr_rows(_AGG_TBL)} WHERE cbin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    {t1_nxt}
  UNION ALL
    SELECT 'nxt', 2, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s AND {_HOUR_COL} = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 'nxt', 3, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s AND direction_bin IN (%s, %s)
      HAVING SUM(n) >= {T3}
  UNION ALL
    {t4_nxt}
  UNION ALL
    SELECT 'nxt', 5, {_AGG}
      FROM {_nbr_rows(_AGG_TBL)} WHERE {_HOUR_COL} = %s AND cbin IN (%s, %s)
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 'nxt', 6, {_AGG}
      FROM {_nbr_rows(_AGG_TBL)} WHERE cbin IN (%s, %s)
      HAVING SUM(n) >= {T4}
),
best AS (
    SELECT DISTINCT ON (cid) cid, tier, n, t, sum_speed, m2, sum_cos, sum_sin, td
    FROM tiers ORDER BY cid, tier
)
SELECT cid, tier, n, t, sum_speed, m2, sum_cos, sum_sin, {_PCTS}
FROM best
"""


def sql_mode_b(mode: str) -> str:
    """Single-cell 6-tier query (no direction). Tiers 1 and 4 are no-ops in light."""
    if mode == "heavy":
        t1 = (
            f"SELECT 1::smallint AS tier, {_AGG} "
            f"FROM {_FINE_TBL} WHERE {_ALL_SERVERS} AND h3_index = %s AND time_bin = %s HAVING SUM(n) >= {T1}"
        )
        t4 = (
            f"SELECT 4, {_AGG} "
            f"FROM {_FINE_TBL} WHERE {_ALL_SERVERS} AND h3_index = ANY(%s) AND time_bin = %s "
            f"HAVING SUM(n) >= {T4}"
        )
    else:
        t1 = f"SELECT tier, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_b()}) e_t1 WHERE (%s, %s) IS NOT NULL OR true"
        t4 = f"SELECT tier, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_b()}) e_t4 WHERE (%s, %s) IS NOT NULL OR true"
    return f"""
{_with(mode)} tiers AS (
    {t1}
  UNION ALL
    SELECT 2, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s AND {_HOUR_COL} = %s
      HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 3, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s
      HAVING SUM(n) >= {T3}
  UNION ALL
    {t4}
  UNION ALL
    SELECT 5, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = ANY(%s) AND {_HOUR_COL} = %s
      HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 6, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = ANY(%s)
      HAVING SUM(n) >= {T4}
)
SELECT tier, n, t, sum_speed, m2, sum_cos, sum_sin, {_PCTS}
FROM tiers ORDER BY tier LIMIT 1
"""


def sql_mode_c(mode: str) -> str:
    """Per-direction-bin 6-tier query for a single cell + neighbours, in the cell's bins."""
    if mode == "heavy":
        t1 = (
            f"SELECT 1::smallint AS tier, direction_bin, {_AGG} "
            f"FROM {_FINE_TBL} WHERE {_ALL_SERVERS} AND h3_index = %s AND time_bin = %s "
            f"GROUP BY direction_bin HAVING SUM(n) >= {T1}"
        )
        t4 = (
            f"SELECT 4, cbin, {_AGG} "
            f"FROM {_nbr_rows(_FINE_TBL, f' AND x.{_ALL_SERVERS}')} WHERE time_bin = %s "
            f"GROUP BY cbin HAVING SUM(n) >= {T4}"
        )
    else:
        # column ORDER must match the real branches (tier first): UNION ALL is
        # positional and takes names from the first branch — a (direction_bin,
        # tier) wrapper here name-swaps the whole CTE in light mode
        t1 = f"SELECT tier, direction_bin, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_c()}) e_t1 WHERE (%s, %s) IS NOT NULL OR true"
        t4 = f"SELECT tier, direction_bin, n, t, sum_speed, m2, sum_cos, sum_sin, td FROM ({_empty_row_c()}) e_t4 WHERE (%s, %s, %s) IS NOT NULL OR true"
    return f"""
{_with(mode)} tiers AS (
    {t1}
  UNION ALL
    SELECT 2, direction_bin, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s AND {_HOUR_COL} = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T2}
  UNION ALL
    SELECT 3, direction_bin, {_AGG}
      FROM {_AGG_TBL} WHERE h3_index = %s
      GROUP BY direction_bin HAVING SUM(n) >= {T3}
  UNION ALL
    {t4}
  UNION ALL
    SELECT 5, cbin, {_AGG}
      FROM {_nbr_rows(_AGG_TBL)} WHERE {_HOUR_COL} = %s
      GROUP BY cbin HAVING SUM(n) >= {T4}
  UNION ALL
    SELECT 6, cbin, {_AGG}
      FROM {_nbr_rows(_AGG_TBL)}
      GROUP BY cbin HAVING SUM(n) >= {T4}
),
best AS (
    SELECT DISTINCT ON (direction_bin) direction_bin, tier, n, t, sum_speed, m2, sum_cos, sum_sin, td
    FROM tiers ORDER BY direction_bin, tier
)
SELECT direction_bin, tier, n, t, sum_speed, m2, sum_cos, sum_sin, {_PCTS}
FROM best ORDER BY direction_bin
"""


def get_mode(conn) -> str:
    """Read fuposta.h3_mode from km_settings; default light. Cheap and per-request."""
    try:
        cur = conn.cursor()
        cur.execute("SELECT value FROM km_settings WHERE key = 'fuposta.h3_mode'")
        row = cur.fetchone()
        cur.close()
        v = row[0] if row else None
        return "heavy" if v == "heavy" else "light"
    except Exception:
        return "light"


_COLS_A = ("cid", "tier", "n", "t", "sum_speed", "m2", "sum_cos", "sum_sin", "percentiles")
_COLS_B = ("tier", "n", "t", "sum_speed", "m2", "sum_cos", "sum_sin", "percentiles")
_COLS_C = (
    "direction_bin",
    "tier",
    "n",
    "t",
    "sum_speed",
    "m2",
    "sum_cos",
    "sum_sin",
    "percentiles",
)


def _params_mode_a(
    h3_int, nbr_ints, time_bin, current_hour, dir_a, dir_b, nxt_int, nxt_nbrs, nxt_a, nxt_b
):
    """Each cell's pair is in its own bins; the neighbour tiers take theirs into the cell's."""
    return (
        h3_int,
        time_bin,
        dir_a,
        dir_b,
        h3_int,
        current_hour,
        dir_a,
        dir_b,
        h3_int,
        dir_a,
        dir_b,
        nbr_ints,
        h3_int,
        time_bin,
        dir_a,
        dir_b,
        nbr_ints,
        h3_int,
        current_hour,
        dir_a,
        dir_b,
        nbr_ints,
        h3_int,
        dir_a,
        dir_b,
        nxt_int,
        time_bin,
        nxt_a,
        nxt_b,
        nxt_int,
        current_hour,
        nxt_a,
        nxt_b,
        nxt_int,
        nxt_a,
        nxt_b,
        nxt_nbrs,
        nxt_int,
        time_bin,
        nxt_a,
        nxt_b,
        nxt_nbrs,
        nxt_int,
        current_hour,
        nxt_a,
        nxt_b,
        nxt_nbrs,
        nxt_int,
        nxt_a,
        nxt_b,
    )


def _params_mode_b(h3_int, nbr_ints, time_bin, current_hour):
    return (
        h3_int,
        time_bin,
        h3_int,
        current_hour,
        h3_int,
        nbr_ints,
        time_bin,
        nbr_ints,
        current_hour,
        nbr_ints,
    )


def _params_mode_c(h3_int, nbr_ints, time_bin, current_hour):
    """The neighbour tiers take the neighbours' bins into the cell's."""
    return (
        h3_int,
        time_bin,
        h3_int,
        current_hour,
        h3_int,
        nbr_ints,
        h3_int,
        time_bin,
        nbr_ints,
        h3_int,
        current_hour,
        nbr_ints,
        h3_int,
    )


def derive_stats(row: dict, resolution: str, bin_bearing: float = None) -> dict:
    # n stays the fix count (gate / display); t is the dwell-seconds weight that means
    # / stddev / heading-vector length divide by. Weighted population stats (no Bessel
    # for weighted samples), so stddev = sqrt(m2/t), not sqrt(m2/(n-1)).
    n = row["n"] or 0
    t = row["t"] or 0.0
    sum_speed = row["sum_speed"] or 0.0
    m2 = row["m2"] or 0.0
    sum_cos = row["sum_cos"] or 0.0
    sum_sin = row["sum_sin"] or 0.0
    pcts = row["percentiles"]

    mean = sum_speed / t if t > 0 else 0.0
    stddev = math.sqrt(max(m2 / t, 0.0)) if t > 0 else 0.0
    heading = (math.degrees(math.atan2(sum_sin, sum_cos)) + 360) % 360 if t > 0 else None
    r_bar = math.sqrt(sum_cos**2 + sum_sin**2) / t if t > 0 else 0.0

    out = {
        "n": n,
        "resolution": resolution,
        "mean_speed": round(mean, 2),
        "stddev": round(stddev, 2),
        "mean_heading": round(heading, 1) if heading is not None else None,
        "r_bar": round(r_bar, 3),
    }
    if bin_bearing is not None:
        out["bin_bearing"] = round(bin_bearing, 1)
    if pcts is not None:
        out["p05"] = round(pcts[0], 2)
        out["p25"] = round(pcts[1], 2)
        out["p50"] = round(pcts[2], 2)
        out["p75"] = round(pcts[3], 2)
        out["p95"] = round(pcts[4], 2)
        out["iqr"] = round(pcts[3] - pcts[1], 2)
    return out
