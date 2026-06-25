#!/usr/bin/env python3
"""
H3 Stats Ingestor
=================
Streams despiked km_positions (per device, ORDER BY id ASC) and accumulates
Welford statistics into km_h3_stats (kalamaps_db).

Design constraints:
  1. Fast        — vectorized pandas/numpy, bulk execute_values upsert
  2. Resumable   — per-(server,device) system_cursors high-water mark + idempotency guard
  3. Streamable  — configurable CHUNK_SIZE, clean SIGINT/SIGTERM shutdown
  4. Per-(server,device) — one cursor per (server,device), round-robin. Traccar ids are a
                   per-instance serial, so a single global cursor (live device at high ids)
                   would strand another device's freshly-backfilled low ids → heatmap hole;
                   and two servers' id spaces overlap, so the key carries server_id too.
                   Each (server,device) loads its history then keeps up = one ascending id
                   stream, so this needs no dual front.

Run:
    python3 ingestor.py

Environment variables:
    POSTGRES_DB / USER / PASSWORD / HOST / PORT
    INGESTOR_CHUNK_SIZE   (default 50000)
    INGESTOR_H3_RES       (default 12 — use even resolutions: 12, 10, 8…)
    INGESTOR_MIN_KMH      (default 2.0)
    INGESTOR_SLEEP_S      (default 5 — seconds to sleep when queue is empty)
"""

import logging
import math
import os
import signal
import time

import h3
import numpy as np
import pandas as pd
import psycopg2
import psycopg2.extras

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("ingestor")

# ── Configuration ─────────────────────────────────────────────────────────────

DB_CONFIG = {
    "dbname": os.environ.get("KM_DB", os.environ.get("POSTGRES_DB", "kalamaps_db")),
    "user": os.environ.get("POSTGRES_USER", "kalamaps_user"),
    "password": os.environ.get("POSTGRES_PASSWORD", "change_me_db_password"),
    "host": os.environ.get("POSTGRES_HOST", "kalamaps_postgis"),
    "port": int(os.environ.get("POSTGRES_PORT", "5432")),
}

CHUNK_SIZE = int(os.environ.get("INGESTOR_CHUNK_SIZE", 50_000))
H3_RES = int(os.environ.get("INGESTOR_H3_RES", 12))
MIN_SPEED_KMH = float(os.environ.get("INGESTOR_MIN_KMH", 2.0))
SLEEP_S = float(os.environ.get("INGESTOR_SLEEP_S", 5.0))
# DB-down is not a crash: retry the connection in-process with backoff (cap
# RECONNECT_MAX_S) so a postgis bounce doesn't fast-cycle the container.
RECONNECT_BASE_S = float(os.environ.get("INGESTOR_RECONNECT_BASE_S", 5))
RECONNECT_MAX_S = float(os.environ.get("INGESTOR_RECONNECT_MAX_S", 30))
# Δt cap (s): a per-fix backward gap longer than this is clamped, so a stop or a gap
# can't inflate one fix's dwell weight. 30s default; override INGESTOR_T_CAP_S.
T_CAP_S = float(os.environ.get("INGESTOR_T_CAP_S", 30.0))
# h3_mode startup fallback (km_settings fuposta.h3_mode is live and overrides this).
H3_MODE_DEFAULT = os.environ.get("INGESTOR_H3_MODE", "light")
DEVSCAN_S = float(
    os.environ.get("INGESTOR_DEVSCAN_S", 30)
)  # device-list + settings refresh cadence
WORKER_NAME = "h3_ingestor"
KM_WORKER_NAME = "fuposta-ingestor"  # heartbeat row in km_workers (System tab liveness)
KM_WORKER_VERSION = "0.2.0"
HEARTBEAT_TICK_S = 60  # System tab: alive = age < 3*tick_s

# Coarse-cell resolutions materialised in km_h3_agg_all (low-zoom viewport + speed-lookup
# flood). r12 is km_h3_agg itself by h3_index. by_dir is r10 only (speed-lookup).
ALL_ROLLUP_RES = [2, 4, 6, 8, 10]
BYDIR_ROLLUP_RES = [10]

SCHEMA_FILE = os.path.join(os.path.dirname(__file__), "ingestor_schema.sql")

# ── Graceful shutdown ─────────────────────────────────────────────────────────

_stop = False


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — will stop after current chunk")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def _sleep_interruptible(secs):
    """Sleep up to secs, waking early on _stop so shutdown stays responsive."""
    for _ in range(int(secs)):
        if _stop:
            return
        time.sleep(1)


def connect_with_retry():
    """psycopg2.connect, but a down DB is not fatal: retry in-process with
    backoff (capped at RECONNECT_MAX_S) instead of crashing the ingestor — which
    start.sh would turn into a container restart cycle. A non-DB crash still
    propagates and restarts the container."""
    delay = RECONNECT_BASE_S
    while not _stop:
        try:
            return psycopg2.connect(**DB_CONFIG)
        except psycopg2.Error as e:
            log.error(f"DB unreachable ({e!r}) — retrying in {delay:.0f}s")
            _sleep_interruptible(delay)
            delay = min(delay * 2, RECONNECT_MAX_S)
    return None


# ── H3 helpers ────────────────────────────────────────────────────────────────

# np.vectorize wraps the h3 call; faster than df.apply but still per-element.
# For 50k rows with ~1k unique cells this is the practical ceiling without C extensions.
_latlng_to_cell = np.vectorize(lambda lat, lon: h3.latlng_to_cell(lat, lon, H3_RES))


def compass_bearing(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(math.radians, [lat1, lon1, lat2, lon2])
    dlon = lon2 - lon1
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def circ_mid(a, b):
    return (a + ((b - a) % 360) / 2) % 360


def get_12_bin_centers(cell: str) -> np.ndarray:
    """
    12 H3-aligned bin center bearings for cell:
      6 edge bins  = bearing from centroid to each of 6 neighbor centroids
      6 vertex bins = circular midpoint between consecutive edge bearings
    Returns sorted float64 array of 12 values in [0, 360).
    """
    clat, clon = h3.cell_to_latlng(cell)
    edge_b = sorted(
        compass_bearing(clat, clon, *h3.cell_to_latlng(n))
        for n in (set(h3.grid_disk(cell, 1)) - {cell})
    )
    vertex_b = [circ_mid(edge_b[i], edge_b[(i + 1) % 6]) for i in range(6)]
    return np.array(sorted(edge_b + vertex_b), dtype=np.float64)


# ── Direction bin assignment ───────────────────────────────────────────────────


def assign_direction_bins(
    course_arr: np.ndarray,
    cell_str_arr: np.ndarray,
    bin_cache: dict,
) -> np.ndarray:
    """
    Assign each GPS course to one of 12 H3-aligned bins for its cell.
    Vectorized: O(unique_cells) cache misses + O(n * 12) distance matrix per unique cell.
    """
    result = np.empty(len(course_arr), dtype=np.int16)
    for cell in np.unique(cell_str_arr):
        if cell not in bin_cache:
            bin_cache[cell] = get_12_bin_centers(cell)
        mask = cell_str_arr == cell
        c = course_arr[mask, np.newaxis]  # (m, 1)
        centers = bin_cache[cell][np.newaxis, :]  # (1, 12)
        diffs = np.abs(c - centers) % 360
        result[mask] = np.minimum(diffs, 360 - diffs).argmin(axis=1)
    return result


# ── Database helpers ──────────────────────────────────────────────────────────


# All h3 tables share the same n+t accumulator merge. n = fix count (additive); t = Σ Δt
# dwell seconds (additive, the weight); sum_speed = Σ speed·Δt. m2 (Δt-weighted sum of squared
# deviations) merges via the parallel-variance combine with t — NOT n — as the weight. The
# weighted tdigest is built on INSERT from (speeds[], int weights[]) and merged on conflict.
def _merge_set(tbl, *, m2=True, vectors=True, audit=False, tdigest=True):
    parts = [
        f"n = {tbl}.n + EXCLUDED.n",
        f"t = {tbl}.t + EXCLUDED.t",
        f"sum_speed = {tbl}.sum_speed + EXCLUDED.sum_speed",
    ]
    if m2:
        # Parallel-variance cross-term, t-weighted. COALESCE→0: when either side's t=0
        # (a first-fix with Δt=0), the cross-term is genuinely 0, but NULLIF(0,0) would
        # propagate NULL through the means and null the whole m2. Guard it.
        parts.append(
            f"m2 = {tbl}.m2 + EXCLUDED.m2 + COALESCE(POWER("
            f"EXCLUDED.sum_speed / NULLIF(EXCLUDED.t, 0) - {tbl}.sum_speed / NULLIF({tbl}.t, 0), 2)"
            f" * ({tbl}.t * EXCLUDED.t) / NULLIF({tbl}.t + EXCLUDED.t, 0), 0)"
        )
    if vectors:
        parts.append(f"sum_cos = {tbl}.sum_cos + EXCLUDED.sum_cos")
        parts.append(f"sum_sin = {tbl}.sum_sin + EXCLUDED.sum_sin")
        parts.append(f"lowest_fixtime  = LEAST({tbl}.lowest_fixtime,  EXCLUDED.lowest_fixtime)")
        parts.append(f"highest_fixtime = GREATEST({tbl}.highest_fixtime, EXCLUDED.highest_fixtime)")
    if audit:
        parts.append(f"highest_pos_id = GREATEST({tbl}.highest_pos_id, EXCLUDED.highest_pos_id)")
    if tdigest:
        parts.append(
            f"t_digest_state = (SELECT tdigest(t) FROM "
            f"(VALUES ({tbl}.t_digest_state), (EXCLUDED.t_digest_state)) v(t))"
        )
    return ",\n    ".join(parts)


# Weighted-tdigest INSERT expression: tdigest(speed, weight, compression) over unnested arrays.
_TD_EXPR = "(SELECT tdigest(s, w, 100) FROM unnest(%s::float8[], %s::bigint[]) AS d(s, w))"

# km_h3_stats (heavy fine head): per (server, device, h3, time_bin, dir)
UPSERT_STATS = f"""
INSERT INTO km_h3_stats (
    server_id, h3_index, time_bin, direction_bin, device_id,
    n, t, sum_speed, m2, sum_cos, sum_sin,
    lowest_fixtime, highest_fixtime, highest_pos_id, t_digest_state
) VALUES %s
ON CONFLICT (server_id, h3_index, time_bin, direction_bin, device_id) DO UPDATE SET
    {_merge_set("km_h3_stats", audit=True)}
"""
UPSERT_STATS_TEMPLATE = "(" + ", ".join(["%s"] * 14) + ", " + _TD_EXPR + ")"

# km_h3_agg (consumer-facing aggregate): per (h3, hour_of_day, dir), device/server-blind
UPSERT_AGG = f"""
INSERT INTO km_h3_agg (
    h3_index, hour_of_day, direction_bin,
    n, t, sum_speed, m2, sum_cos, sum_sin,
    lowest_fixtime, highest_fixtime, t_digest_state
) VALUES %s
ON CONFLICT (h3_index, hour_of_day, direction_bin) DO UPDATE SET
    {_merge_set("km_h3_agg")}
"""
UPSERT_AGG_TEMPLATE = "(" + ", ".join(["%s"] * 11) + ", " + _TD_EXPR + ")"

# km_h3_agg_all (coarse all-collapse rollup): per (resolution, cell)
UPSERT_ALL = f"""
INSERT INTO km_h3_agg_all (resolution, cell, n, t, sum_speed, m2, t_digest_state) VALUES %s
ON CONFLICT (resolution, cell) DO UPDATE SET
    {_merge_set("km_h3_agg_all", vectors=False)}
"""
UPSERT_ALL_TEMPLATE = "(" + ", ".join(["%s"] * 6) + ", " + _TD_EXPR + ")"

# km_h3_agg_by_dir (coarse by-direction rollup): per (resolution, dir, cell); no m2/tdigest
UPSERT_BYDIR = f"""
INSERT INTO km_h3_agg_by_dir (resolution, direction_bin, cell, n, t, sum_speed) VALUES %s
ON CONFLICT (resolution, direction_bin, cell) DO UPDATE SET
    {_merge_set("km_h3_agg_by_dir", m2=False, vectors=False, tdigest=False)}
"""
UPSERT_BYDIR_TEMPLATE = "(" + ", ".join(["%s"] * 6) + ")"


def apply_schema(conn):
    with open(SCHEMA_FILE) as f:
        sql = f.read()
    with conn.cursor() as cur:
        cur.execute(sql)
    conn.commit()
    log.info("Schema applied")


def get_cursors(conn) -> dict:
    """All per-(server,device) high-water marks for this worker:
    {(server_id, device_id) -> last_pos_id}. Missing pairs default to 0 at read time."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT server_id, device_id, last_pos_id FROM system_cursors WHERE worker_name = %s",
            (WORKER_NAME,),
        )
        out = {(str(s), int(d)): int(p) for s, d, p in cur.fetchall()}
    conn.commit()
    return out


def advance_cursor(conn, server_id: str, device_id: int, pos: int):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (worker_name, server_id, device_id)
            DO UPDATE SET last_pos_id = EXCLUDED.last_pos_id
        """,
            (WORKER_NAME, server_id, device_id, pos),
        )
    conn.commit()


def heartbeat(conn, enabled_count: int, mode: str):
    """Liveness beacon to km_workers — the System tab derives `alive` from
    now()-last_seen vs 3*tick_s, so this must tick whether or not there is work.
    LIVENESS only; h3 data-freshness ('behind') is a separate axis the webservice
    derives from km_h3_agg. `h3_mode` reports the ingestor's ACTIVE mode — the UI can
    compare it to the fuposta.h3_mode setting to show a pending switch/rebuild. Best-effort:
    a not-yet-bootstrapped km_workers (the loader owns the table) must not kill the ingestor."""
    try:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO km_workers (name, last_seen, version, detail)
                   VALUES (%s, now(), %s, %s)
                   ON CONFLICT (name) DO UPDATE
                     SET last_seen = now(), version = EXCLUDED.version, detail = EXCLUDED.detail""",
                (
                    KM_WORKER_NAME,
                    KM_WORKER_VERSION,
                    psycopg2.extras.Json(
                        {
                            "tick_s": HEARTBEAT_TICK_S,
                            "h3_enabled_devices": enabled_count,
                            "h3_mode": mode,
                        }
                    ),
                ),
            )
        conn.commit()
    except psycopg2.Error:
        conn.rollback()


def get_device_ids(conn) -> list:
    """The DESIRED h3 set: enabled, non-disabled devices (h3_enabled is declarative
    demand), as (server_id, device_id) pairs — km_devices is composite-keyed, so the
    same Traccar id on two servers is two independent devices. A pair with no new clean
    rows just yields an empty fetch. Opting one out (h3_enabled=false) drops it from this
    set; reconcile_dropped() then purges its cells + cursor — the set of (server,device)
    with h3 stats == this set."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT server_id, device_id FROM km_devices "
            "WHERE h3_enabled AND NOT disabled ORDER BY server_id, device_id"
        )
        ids = [(str(s), int(d)) for s, d in cur.fetchall()]
    conn.commit()
    return ids


def reconcile_dropped(conn, cursors: dict, desired: set, mode: str):
    """Purge (server,device) pairs that left the desired h3 set (opted out / disabled /
    removed). Behaviour depends on mode:
    - heavy: delete the pair's km_h3_stats cells + system_cursors row. The pair's
      contribution to km_h3_agg also goes (heavy derives agg per tick, and the next
      derive will be device-blind anyway, but the historical heavy rows are gone). For a
      clean purge from the agg too, schedule fuposta.rebuild.
    - light: cells are device-blind in km_h3_agg, so we cannot surgically remove a
      single device's contribution. Stop further ingest (clear cursor) and warn the
      admin; a fuposta.rebuild clears the residual.
    Returns the stale pairs purged (caller prunes its in-memory cursors)."""
    stale = set(cursors) - desired
    for server_id, dev in stale:
        with conn.cursor() as cur:
            if mode == "heavy":
                cur.execute(
                    "DELETE FROM km_h3_stats WHERE server_id = %s AND device_id = %s",
                    (server_id, dev),
                )
            cur.execute(
                "DELETE FROM system_cursors WHERE worker_name = %s AND server_id = %s AND device_id = %s",
                (WORKER_NAME, server_id, dev),
            )
        conn.commit()
        if mode == "heavy":
            log.info(f"server={server_id} dev={dev} purged from h3 (heavy: fine head deleted)")
        else:
            log.warning(
                f"server={server_id} dev={dev} left the h3 set in light mode — ingest stopped "
                "but the device's historical contribution remains in km_h3_agg "
                "(device-blind, can't surgically remove). Run a fuposta.rebuild to clear it."
            )
    return stale


def wait_for_source_table(conn, table: str = "km_positions"):
    """Block until the source table exists (the loader bootstraps km_positions)."""
    while not _stop:
        with conn.cursor() as cur:
            cur.execute("SELECT to_regclass(%s)", (table,))
            present = cur.fetchone()[0] is not None
        conn.commit()
        if present:
            return True
        log.info(f"Source table {table} not present yet — waiting {SLEEP_S}s")
        time.sleep(SLEEP_S)
    return False


def ensure_ingest_column(conn):
    """h3_ingested marks km_positions rows already aggregated into km_h3_stats — ingestion
    progress lives on the row (order-independent), not a cursor. km_positions is loader-owned,
    so add it here after the source table exists. Idempotent; the partial index keeps the
    'not yet ingested' fetch cheap as the done set grows."""
    with conn.cursor() as cur:
        cur.execute(
            "ALTER TABLE km_positions ADD COLUMN IF NOT EXISTS "
            "h3_ingested boolean NOT NULL DEFAULT false"
        )
        cur.execute("DROP INDEX IF EXISTS km_positions_h3_pending_idx")  # old (deviceid,id) shape
        cur.execute(
            "CREATE INDEX IF NOT EXISTS km_positions_h3_pending_sd_idx "
            "ON km_positions (server_id, deviceid, id) WHERE is_spike = false AND h3_ingested = false"
        )
    conn.commit()


# ── Batch processing ──────────────────────────────────────────────────────────


def compute_dt_s(df: pd.DataFrame, prev_fixtime_ns):
    """Backward Δt (seconds) per fix for a single (server,device) chunk: the gap to the
    previous fix in fixtime order, clamped to [0, T_CAP_S] (a stop or gap can't inflate one
    fix's weight). The chunk is single-(server,device) (fetch is per pair), and id order is
    NOT fixtime order for backfill, so we sort by fixtime here. prev_fixtime_ns = the last
    fixtime (ns) seen for this pair across chunks, or None. Returns (dt aligned to df's row
    order, new last fixtime ns). Computed on the UNFILTERED chunk so non-motion clean fixes
    bound Δt (avoids an overlong gap after a stop)."""
    ft_ns = pd.to_datetime(df["fixtime"]).values.astype(np.int64)
    order = np.argsort(ft_ns)
    sns = ft_ns[order]
    first_dt = (
        float(np.clip((sns[0] - prev_fixtime_ns) / 1e9, 0.0, T_CAP_S))
        if prev_fixtime_ns is not None
        else 0.0
    )
    if len(sns) > 1:
        sorted_dt = np.concatenate([[first_dt], np.clip(np.diff(sns) / 1e9, 0.0, T_CAP_S)])
    else:
        sorted_dt = np.array([first_dt])
    dt = np.empty(len(df), dtype=np.float64)
    dt[order] = sorted_dt
    return dt, int(sns[-1])


def process_chunk(df: pd.DataFrame, bin_cache: dict, min_speed_knots: float, prev_fixtime_ns):
    """Raw km_positions chunk → fine-grain (h3@res12, time_bin, direction_bin) weighted
    aggregate. Time-weighted: t = Σ Δt, sum_speed = Σ speed·Δt, sum_sq = Σ speed²·Δt (→ m2 at
    any grain = sum_sq − sum_speed²/t), sum_cos/sin = Σ heading·Δt. n stays the fix COUNT.
    speeds/weights are carried for the weighted tdigest. Returns (agg_df, new_last_fixtime_ns)."""
    # ① Backward Δt on the UNFILTERED chunk (non-motion fixes bound the gap)
    dt_raw, new_last = compute_dt_s(df, prev_fixtime_ns)

    # ② Filter: Traccar motion flag + speed threshold; keep dt aligned
    moving = df["attributes"].str.contains(r'"motion":\s*true', na=False, regex=True) & (
        df["speed"] > min_speed_knots
    )
    mask = moving.to_numpy()
    df = df[moving]
    dt = dt_raw[mask]
    if df.empty:
        return pd.DataFrame(), new_last

    # ③ Speed knots → km/h; H3 cell; time_bin; direction_bin; heading vectors
    speed_kmh = df["speed"].to_numpy() * 1.852
    cell_strs = _latlng_to_cell(df["latitude"].to_numpy(), df["longitude"].to_numpy())
    h3_ints = np.array([int(c, 16) for c in cell_strs], dtype=np.int64)
    ft = pd.to_datetime(df["fixtime"])
    time_bins = (ft.dt.dayofweek * 24 + ft.dt.hour).to_numpy(dtype=np.int16)
    course_arr = df["course"].to_numpy(dtype=np.float64)
    dir_bins = assign_direction_bins(course_arr, cell_strs, bin_cache)
    course_rad = np.radians(course_arr)

    # ④ Δt-weighted columns; integer tdigest weights (min 1 so no fix is dropped)
    work = pd.DataFrame(
        {
            "h3_index": h3_ints,
            "time_bin": time_bins,
            "direction_bin": dir_bins,
            "dt": dt,
            "speed_dt": speed_kmh * dt,
            "speed_sq_dt": speed_kmh**2 * dt,
            "cos_dt": np.cos(course_rad) * dt,
            "sin_dt": np.sin(course_rad) * dt,
            "speed_kmh": speed_kmh,
            "weight": np.maximum(1, np.round(dt)).astype(np.int64),
            "fixtime": df["fixtime"].to_numpy(),
            "pos_id": df["id"].to_numpy(),
        }
    )

    agg = (
        work.groupby(["h3_index", "time_bin", "direction_bin"], sort=False)
        .agg(
            n=("speed_kmh", "count"),
            t=("dt", "sum"),
            sum_speed=("speed_dt", "sum"),
            sum_sq=("speed_sq_dt", "sum"),
            sum_cos=("cos_dt", "sum"),
            sum_sin=("sin_dt", "sum"),
            lowest_fixtime=("fixtime", "min"),
            highest_fixtime=("fixtime", "max"),
            highest_pos_id=("pos_id", "max"),
            speeds=("speed_kmh", list),
            weights=("weight", list),
        )
        .reset_index()
    )
    return agg, new_last


# ── Main loop ─────────────────────────────────────────────────────────────────

# h3 aggregation is order-independent — each clean row need only be processed ONCE, in any
# order. The loader despikes km_positions lazily (is_spike NULL until resolved) and id order
# is NOT fixtime order (backfilled history gets the highest ids), so any single forward
# cursor either skips un-despiked rows or stalls behind a low-id one (a
# stall). Instead we track ingestion directly: fetch clean rows not yet ingested, then mark
# them. km_positions_h3_pending_idx keeps the pending fetch cheap as the done set grows.
FETCH_SQL = """
SELECT id, deviceid, fixtime,
       ST_Y(geom) AS latitude, ST_X(geom) AS longitude,
       speed, course, attributes
FROM km_positions
WHERE server_id = %s AND deviceid = %s AND is_spike = false AND h3_ingested = false
ORDER BY id ASC
LIMIT %s
"""

# Mark a fetched batch consumed. The fetch is the lowest-N pending by id, so [lo, hi] covers
# exactly that batch; the is_spike/h3_ingested guards keep it to clean, not-yet-marked rows
# (un-despiked NULLs in the range stay pending). Runs in the upsert's tx so a crash can't
# leave rows upserted-but-unmarked → double count on re-fetch.
MARK_SQL = """
UPDATE km_positions SET h3_ingested = true
WHERE server_id = %s AND deviceid = %s AND id >= %s AND id <= %s AND is_spike = false AND h3_ingested = false
"""


# m2 (Δt-weighted sum of squared deviations) at any grain = sum_sq − sum_speed²/t, where
# sum_sq = Σ speed²·Δt. So we carry sum_sq through the fine agg and derive m2 per target.
def _m2(sum_sq, sum_speed, t):
    t = float(t)
    m = float(sum_sq) - (float(sum_speed) ** 2 / t if t > 0 else 0.0)
    return m if m > 0.0 else 0.0  # variance ≥ 0; kill float-cancellation negatives


def _concat(series):
    out = []
    for lst in series:
        out.extend(lst)
    return out


def _parent_map(h3_ints, resolutions):
    """{h3_int -> {res -> parent_cell_int}} for the unique res12 cells in the chunk."""
    out = {}
    for h in h3_ints:
        s = format(int(h), "x")
        out[int(h)] = {res: int(h3.cell_to_parent(s, res), 16) for res in resolutions}
    return out


def _records_stats(agg, server_id, device_id):
    return [
        (
            server_id,
            int(r.h3_index),
            int(r.time_bin),
            int(r.direction_bin),
            int(device_id),
            int(r.n),
            float(r.t),
            float(r.sum_speed),
            _m2(r.sum_sq, r.sum_speed, r.t),
            float(r.sum_cos),
            float(r.sum_sin),
            r.lowest_fixtime,
            r.highest_fixtime,
            int(r.highest_pos_id),
            [float(x) for x in r.speeds],
            [int(w) for w in r.weights],
        )
        for r in agg.itertuples(index=False)
    ]


def _records_agg(agg):
    a = agg.copy()
    a["hour_of_day"] = (a["time_bin"] % 24).astype(int)
    g = (
        a.groupby(["h3_index", "hour_of_day", "direction_bin"], sort=False)
        .agg(
            n=("n", "sum"),
            t=("t", "sum"),
            sum_speed=("sum_speed", "sum"),
            sum_sq=("sum_sq", "sum"),
            sum_cos=("sum_cos", "sum"),
            sum_sin=("sum_sin", "sum"),
            lowest_fixtime=("lowest_fixtime", "min"),
            highest_fixtime=("highest_fixtime", "max"),
            speeds=("speeds", _concat),
            weights=("weights", _concat),
        )
        .reset_index()
    )
    return [
        (
            int(r.h3_index),
            int(r.hour_of_day),
            int(r.direction_bin),
            int(r.n),
            float(r.t),
            float(r.sum_speed),
            _m2(r.sum_sq, r.sum_speed, r.t),
            float(r.sum_cos),
            float(r.sum_sin),
            r.lowest_fixtime,
            r.highest_fixtime,
            [float(x) for x in r.speeds],
            [int(w) for w in r.weights],
        )
        for r in g.itertuples(index=False)
    ]


def _records_all(agg, pmap):
    rows = []
    for res in ALL_ROLLUP_RES:
        a = agg.copy()
        a["cell"] = a["h3_index"].map(lambda h, _r=res: pmap[int(h)][_r])
        g = (
            a.groupby("cell", sort=False)
            .agg(
                n=("n", "sum"),
                t=("t", "sum"),
                sum_speed=("sum_speed", "sum"),
                sum_sq=("sum_sq", "sum"),
                speeds=("speeds", _concat),
                weights=("weights", _concat),
            )
            .reset_index()
        )
        rows.extend(
            (
                res,
                int(r.cell),
                int(r.n),
                float(r.t),
                float(r.sum_speed),
                _m2(r.sum_sq, r.sum_speed, r.t),
                [float(x) for x in r.speeds],
                [int(w) for w in r.weights],
            )
            for r in g.itertuples(index=False)
        )
    return rows


def _records_bydir(agg, pmap):
    rows = []
    for res in BYDIR_ROLLUP_RES:
        a = agg.copy()
        a["cell"] = a["h3_index"].map(lambda h, _r=res: pmap[int(h)][_r])
        g = (
            a.groupby(["cell", "direction_bin"], sort=False)
            .agg(n=("n", "sum"), t=("t", "sum"), sum_speed=("sum_speed", "sum"))
            .reset_index()
        )
        rows.extend(
            (res, int(r.direction_bin), int(r.cell), int(r.n), float(r.t), float(r.sum_speed))
            for r in g.itertuples(index=False)
        )
    return rows


def _ingest_chunk(
    conn,
    df_raw: pd.DataFrame,
    bin_cache: dict,
    server_id: str,
    device_id: int,
    lo_id: int,
    hi_id: int,
    min_speed_knots: float,
    mode: str,
    prev_fixtime_ns,
):
    """Process one fetched chunk → UPSERT the consumer-facing agg + coarse rollups always, and
    the fine km_h3_stats head in heavy mode, AND mark the rows h3_ingested — all in ONE
    transaction so a crash can't leave rows upserted-but-unmarked (→ double count on re-fetch).
    Marks even when the chunk filters to no cells. Returns (n_fine_cells, new_last_fixtime_ns)."""
    agg, new_last = process_chunk(df_raw, bin_cache, min_speed_knots, prev_fixtime_ns)
    ev = psycopg2.extras.execute_values
    with conn.cursor() as cur:
        if not agg.empty:
            pmap = _parent_map(
                agg["h3_index"].unique().tolist(),
                sorted(set(ALL_ROLLUP_RES) | set(BYDIR_ROLLUP_RES)),
            )
            ev(cur, UPSERT_AGG, _records_agg(agg), template=UPSERT_AGG_TEMPLATE, page_size=1000)
            ev(
                cur,
                UPSERT_ALL,
                _records_all(agg, pmap),
                template=UPSERT_ALL_TEMPLATE,
                page_size=1000,
            )
            ev(
                cur,
                UPSERT_BYDIR,
                _records_bydir(agg, pmap),
                template=UPSERT_BYDIR_TEMPLATE,
                page_size=1000,
            )
            if mode == "heavy":
                ev(
                    cur,
                    UPSERT_STATS,
                    _records_stats(agg, server_id, device_id),
                    template=UPSERT_STATS_TEMPLATE,
                    page_size=1000,
                )
        cur.execute(MARK_SQL, (server_id, device_id, lo_id, hi_id))
    conn.commit()
    return len(agg), new_last


def do_mode_switch(conn, old_mode: str, new_mode: str):
    """Apply an h3_mode flip from km_settings.
    - heavy → light: drop the fine head + its cursors. km_h3_agg + rollups are already
      current (heavy was deriving them per tick), so this is INSTANT and the heatmap is
      unaffected. ~0 s.
    - light → heavy: light never wrote km_h3_stats, so heavy needs the fine head built
      from km_positions. Truncate everything and reset h3_ingested so the next ingest
      tick rebuilds in heavy (writing fine + deriving agg + rollups). The heatmap empties
      during the ~1 h rebuild — the build-then-swap shape that would keep it lit is a
      future enhancement (docs/design/h3-light-heavy-mode.md). Cursors clear too.
    """
    log.warning(f"h3_mode switch: {old_mode} -> {new_mode}")
    with conn.cursor() as cur:
        if old_mode == "heavy" and new_mode == "light":
            cur.execute("TRUNCATE km_h3_stats")
            cur.execute("DELETE FROM system_cursors WHERE worker_name = %s", (WORKER_NAME,))
            log.warning("heavy→light: dropped fine head; agg + rollups unaffected (instant)")
        elif old_mode == "light" and new_mode == "heavy":
            cur.execute("TRUNCATE km_h3_stats, km_h3_agg, km_h3_agg_all, km_h3_agg_by_dir")
            cur.execute("DELETE FROM system_cursors WHERE worker_name = %s", (WORKER_NAME,))
            cur.execute(
                "UPDATE km_positions SET h3_ingested = false "
                "WHERE is_spike = false AND h3_ingested = true"
            )
            log.warning("light→heavy: truncated all h3 tables; full re-ingest will rebuild")
        else:
            log.warning(f"no-op switch (modes unchanged or unknown): {old_mode} -> {new_mode}")
    conn.commit()


def snapshot_settings(conn):
    """Read the fuposta.* LIVE runtime knobs from km_settings, falling back to env defaults.
    Re-read on the devscan cadence so an admin edit takes effect within DEVSCAN_S, no restart.
    min_speed_kmh is deliberately NOT here — it is startup-pinned (see startup_min_speed_knots)."""
    with conn.cursor() as cur:
        cur.execute("SELECT key, value FROM km_settings WHERE key LIKE 'fuposta.%%'")
        s = {k: v for k, v in cur.fetchall()}
    conn.commit()
    mode = s.get("fuposta.h3_mode", H3_MODE_DEFAULT)
    if mode not in ("heavy", "light"):
        mode = "light"
    return {"h3_mode": mode}


def startup_min_speed_knots(conn):
    """Read the h3-ingestion speed floor ONCE, at process start. Unlike h3_mode this is
    NOT re-read live: changing the floor mid-stream would aggregate rows into the same cells
    under two different thresholds with no boundary. So it is pinned at startup — a UI edit
    applies only after a fuposta restart. Falls back to INGESTOR_MIN_KMH (then 2.0) if
    km_settings is not yet available at boot."""
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT value FROM km_settings WHERE key = 'fuposta.min_speed_kmh'")
            row = cur.fetchone()
        conn.commit()
        kmh = float(row[0]) if row else MIN_SPEED_KMH
    except psycopg2.Error:
        conn.rollback()
        kmh = MIN_SPEED_KMH
    return kmh / 1.852


def main():
    log.info(
        f"Ingestor starting | H3_RES={H3_RES} CHUNK={CHUNK_SIZE} MIN_SPEED={MIN_SPEED_KMH:.1f} km/h"
    )

    conn = connect_with_retry()
    if conn is None:
        return
    apply_schema(conn)

    cursors = get_cursors(conn)  # {(server_id, device_id) -> last_pos_id}
    log.info(f"Resuming {len(cursors)} per-(server,device) cursor(s)")

    if not wait_for_source_table(conn):
        conn.close()
        return
    ensure_ingest_column(conn)

    # Speed floor pinned at startup (NOT live) — a UI edit needs a fuposta restart.
    min_speed_knots = startup_min_speed_knots(conn)
    log.info(f"h3 ingestion speed floor: {min_speed_knots * 1.852:.1f} km/h (pinned at startup)")

    bin_cache: dict = {}
    chunks_done = 0
    rows_done = 0
    last_devscan = 0.0
    devices: list = []
    last_fixtime: dict = {}  # {(server,device) -> last fixtime ns} for backward Δt across chunks
    # Seed from env default; the first devscan (fires on iteration 1) does the guarded
    # km_settings read inside the loop, so a not-yet-bootstrapped table can't crash startup.
    settings = {"h3_mode": H3_MODE_DEFAULT}
    current_mode = H3_MODE_DEFAULT

    while not _stop:
        try:
            # Refresh the device list periodically so newly enabled devices get
            # picked up, and opted-out ones are purged (cells + cursor).
            if time.time() - last_devscan > DEVSCAN_S:
                devices = get_device_ids(conn)
                for key in reconcile_dropped(conn, cursors, set(devices), current_mode):
                    cursors.pop(key, None)
                settings = snapshot_settings(conn)
                if settings["h3_mode"] != current_mode:
                    do_mode_switch(conn, current_mode, settings["h3_mode"])
                    current_mode = settings["h3_mode"]
                    # The switch reset cursors + h3_ingested (light→heavy) or truncated the
                    # fine head (heavy→light), so drop our in-memory state to match.
                    cursors.clear()
                    last_fixtime.clear()
                last_devscan = time.time()

            heartbeat(conn, len(devices), current_mode)

            # One chunk per device, round-robin — a single big backfilling device
            # can't starve the others' live edge.
            did_work = False
            for server_id, device_id in devices:
                if _stop:
                    break
                # Fetch a batch of not-yet-ingested clean rows (any order). Commit the read
                # immediately — an open SELECT across the sleep holds ACCESS SHARE on
                # km_positions and blocks the loader's bootstrap ALTER TABLE → deadlock.
                with conn.cursor() as cur:
                    cur.execute(FETCH_SQL, (server_id, device_id, CHUNK_SIZE))
                    rows = cur.fetchall()
                    cols = [d[0] for d in cur.description]
                conn.commit()
                if not rows:
                    continue

                did_work = True
                t0 = time.perf_counter()
                df_raw = pd.DataFrame(rows, columns=cols)
                lo_id = int(df_raw["id"].min())
                hi_id = int(df_raw["id"].max())
                n_agg, new_last = _ingest_chunk(
                    conn,
                    df_raw,
                    bin_cache,
                    server_id,
                    device_id,
                    lo_id,
                    hi_id,
                    min_speed_knots,
                    settings["h3_mode"],
                    last_fixtime.get((server_id, device_id)),
                )
                last_fixtime[(server_id, device_id)] = new_last
                # presence marker for reconcile_dropped (id spaces overlap across servers,
                # so the cursor is keyed by (server,device), not device alone)
                advance_cursor(conn, server_id, device_id, hi_id)
                cursors[(server_id, device_id)] = hi_id

                chunks_done += 1
                rows_done += len(df_raw)
                log.info(
                    f"server={server_id} dev={device_id} chunk={chunks_done:4d} | raw={len(df_raw):6d} "
                    f"h3cells={n_agg:5d} | id={lo_id}..{hi_id} "
                    f"| {(time.perf_counter() - t0) * 1000:.0f}ms | cache={len(bin_cache)} cells"
                )

            if not did_work:
                log.debug(f"All devices caught up — sleeping {SLEEP_S}s")
                time.sleep(SLEEP_S)

        except psycopg2.Error as e:
            # One DB hiccup (or a not-yet-ready table after restart) must not kill the
            # ingestor — recover and keep streaming. Reconnect if the connection dropped.
            log.error(f"DB error: {e!r} — recovering in {SLEEP_S}s")
            try:
                conn.rollback()
            except Exception:
                pass
            if conn.closed:
                conn = connect_with_retry()
                if conn is None:
                    break  # _stop during reconnect
                log.info("Reconnected to database")
            else:
                _sleep_interruptible(SLEEP_S)
            continue

    log.info(f"Stopped cleanly (total rows={rows_done}, chunks={chunks_done})")
    if conn is not None:
        conn.close()


if __name__ == "__main__":
    main()
