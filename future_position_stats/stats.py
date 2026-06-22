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

_TBL = "km_h3_stats"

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

_COLS_A = ("cid", "tier", "n", "sum_speed", "m2", "sum_cos", "sum_sin", "percentiles")
_COLS_B = ("tier", "n", "sum_speed", "m2", "sum_cos", "sum_sin", "percentiles")
_COLS_C = ("direction_bin", "tier", "n", "sum_speed", "m2", "sum_cos", "sum_sin", "percentiles")


def _params_mode_a(
    h3_int, nbr_ints, time_bin, current_hour, dir_a, dir_b, nxt_int, nxt_nbrs, nxt_a, nxt_b
):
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
        time_bin,
        dir_a,
        dir_b,
        nbr_ints,
        current_hour,
        dir_a,
        dir_b,
        nbr_ints,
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
        time_bin,
        nxt_a,
        nxt_b,
        nxt_nbrs,
        current_hour,
        nxt_a,
        nxt_b,
        nxt_nbrs,
        nxt_a,
        nxt_b,
    )


def _params_mode_bc(h3_int, nbr_ints, time_bin, current_hour):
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


def derive_stats(row: dict, resolution: str, bin_bearing: float = None) -> dict:
    n = row["n"]
    sum_speed = row["sum_speed"]
    m2 = row["m2"]
    sum_cos = row["sum_cos"]
    sum_sin = row["sum_sin"]
    pcts = row["percentiles"]

    mean = sum_speed / n if n else 0.0
    stddev = math.sqrt(max(m2 / n, 0.0)) if n > 1 else 0.0
    heading = (math.degrees(math.atan2(sum_sin, sum_cos)) + 360) % 360 if n else None
    r_bar = math.sqrt(sum_cos**2 + sum_sin**2) / n if n else 0.0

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
