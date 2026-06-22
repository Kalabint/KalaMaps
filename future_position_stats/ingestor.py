#!/usr/bin/env python3
"""
H3 Stats Ingestor
=================
Streams despiked km_positions (per device, ORDER BY id ASC) and accumulates
Welford statistics into km_h3_stats (kalamaps_db).

Design constraints:
  1. Fast        — vectorized pandas/numpy, bulk execute_values upsert
  2. Resumable   — per-device system_cursors high-water mark + idempotency guard
  3. Streamable  — configurable CHUNK_SIZE, clean SIGINT/SIGTERM shutdown
  4. Per-device  — one cursor per device, round-robin. Traccar ids are a fleet-wide
                   serial, so a single global cursor (live device at high ids) would
                   strand another device's freshly-backfilled low ids → heatmap hole.
                   Each device loads its history then keeps up = one ascending id
                   stream, so per-device needs no dual front.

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
# mat-view refresh cadence. The rollups are lifetime aggregates (even "24h" = hour-of-day pattern,
# not a sliding window), so a tick's delta is negligible while each cycle full-rebuilds everything. Every
# 12h (600s -> 3600s -> 43200s); override via INGESTOR_REFRESH_S. refresh_views lifts work_mem so the
# rebuild sorts stay in RAM instead of spilling ~1GB to disk.
REFRESH_S = float(os.environ.get("INGESTOR_REFRESH_S", 43200))
DEVSCAN_S = float(os.environ.get("INGESTOR_DEVSCAN_S", 30))  # device-list refresh cadence
WORKER_NAME = "h3_ingestor"
KM_WORKER_NAME = "fuposta-ingestor"  # heartbeat row in km_workers (System tab liveness)
KM_WORKER_VERSION = "0.1.0"
HEARTBEAT_TICK_S = 60  # System tab: alive = age < 3*tick_s

# Rollups the map tiles + the fuposta query API read; refreshed here (replaces
# pg_cron). Order matters: km_h3_stats_all_r10 reads from km_h3_stats_all, so the
# base rollups come first.
MATVIEWS = [
    "km_h3_stats_all",
    "km_h3_stats_by_dir",
    "km_h3_stats_24h",
    "km_h3_stats_24h_by_dir",
    "km_h3_stats_all_r8",
    "km_h3_stats_all_r10",
    "km_h3_stats_by_dir_r10",
]

SCHEMA_FILE = os.path.join(os.path.dirname(__file__), "ingestor_schema.sql")

# ── Graceful shutdown ─────────────────────────────────────────────────────────

_stop = False


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — will stop after current chunk")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)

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

UPSERT_SQL = """
INSERT INTO km_h3_stats (
    h3_index, time_bin, direction_bin, device_id,
    lowest_fixtime, highest_fixtime, highest_pos_id,
    n, sum_speed, m2, sum_cos, sum_sin, t_digest_state
) VALUES %s
ON CONFLICT (h3_index, time_bin, direction_bin, device_id) DO UPDATE SET
    n         = km_h3_stats.n + EXCLUDED.n,
    sum_speed = km_h3_stats.sum_speed + EXCLUDED.sum_speed,
    m2        = km_h3_stats.m2 + EXCLUDED.m2
              + POWER(
                    EXCLUDED.sum_speed / NULLIF(EXCLUDED.n, 0)
                  - km_h3_stats.sum_speed / NULLIF(km_h3_stats.n, 0),
                  2)
              * (km_h3_stats.n::FLOAT8 * EXCLUDED.n)
              / NULLIF(km_h3_stats.n + EXCLUDED.n, 0),
    sum_cos         = km_h3_stats.sum_cos + EXCLUDED.sum_cos,
    sum_sin         = km_h3_stats.sum_sin + EXCLUDED.sum_sin,
    lowest_fixtime  = LEAST(km_h3_stats.lowest_fixtime,  EXCLUDED.lowest_fixtime),
    highest_fixtime = GREATEST(km_h3_stats.highest_fixtime, EXCLUDED.highest_fixtime),
    highest_pos_id  = GREATEST(km_h3_stats.highest_pos_id, EXCLUDED.highest_pos_id),
    t_digest_state  = (SELECT tdigest(t) FROM (
                           VALUES (km_h3_stats.t_digest_state),
                                  (EXCLUDED.t_digest_state)
                       ) v(t))
"""

# Template for execute_values: build tdigest from speed array on INSERT side
UPSERT_TEMPLATE = (
    "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,"
    " tdigest_add(NULL::tdigest, %s::float8[], 100))"
)


def apply_schema(conn):
    with open(SCHEMA_FILE) as f:
        sql = f.read()
    with conn.cursor() as cur:
        cur.execute(sql)
    conn.commit()
    log.info("Schema applied")


def get_cursors(conn) -> dict:
    """All per-device high-water marks for this worker: {device_id -> last_pos_id}.
    Missing devices default to 0 (process from the start) at read time."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT device_id, last_pos_id FROM system_cursors WHERE worker_name = %s",
            (WORKER_NAME,),
        )
        out = {int(d): int(p) for d, p in cur.fetchall()}
    conn.commit()
    return out


def advance_cursor(conn, device_id: int, pos: int):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO system_cursors (worker_name, device_id, last_pos_id)
            VALUES (%s, %s, %s)
            ON CONFLICT (worker_name, device_id)
            DO UPDATE SET last_pos_id = EXCLUDED.last_pos_id
        """,
            (WORKER_NAME, device_id, pos),
        )
    conn.commit()


def heartbeat(conn, enabled_count: int):
    """Liveness beacon to km_workers — the System tab derives `alive` from
    now()-last_seen vs 3*tick_s, so this must tick whether or not there is work.
    LIVENESS only; h3 data-freshness ('behind') is a separate axis the webservice
    derives from km_h3_stats. Best-effort: a not-yet-bootstrapped km_workers (the
    loader owns the table) must not kill the ingestor."""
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
                        {"tick_s": HEARTBEAT_TICK_S, "h3_enabled_devices": enabled_count}
                    ),
                ),
            )
        conn.commit()
    except psycopg2.Error:
        conn.rollback()


def get_device_ids(conn) -> list:
    """The DESIRED h3 set: enabled, non-disabled devices (h3_enabled is declarative
    demand). A device with no new clean rows just yields an empty fetch. Opting a
    device out (h3_enabled=false) drops it from this set; reconcile_dropped() then
    purges its cells + cursor — the set of devices with h3 stats == this set."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT device_id FROM km_devices WHERE h3_enabled AND NOT disabled ORDER BY device_id"
        )
        ids = [int(r[0]) for r in cur.fetchall()]
    conn.commit()
    return ids


def reconcile_dropped(conn, cursors: dict, desired: set):
    """Purge devices that left the desired h3 set (opted out / disabled / removed):
    delete their km_h3_stats cells + system_cursors row. The next matview refresh
    drops them from the heatmap. Returns the stale ids purged (caller prunes its
    in-memory cursors). No grace here — the regret window is the UI opt-out
    countdown; a committed opt-out purges, and re-enabling rebuilds from scratch."""
    stale = set(cursors) - desired
    for dev in stale:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM km_h3_stats WHERE device_id = %s", (dev,))
            cur.execute(
                "DELETE FROM system_cursors WHERE worker_name = %s AND device_id = %s",
                (WORKER_NAME, dev),
            )
        conn.commit()
        log.info(f"dev={dev} purged from h3 (left the enabled set)")
    return stale


def refresh_views(conn):
    """Refresh the read-side rollups (CONCURRENTLY — each has a unique index).
    Replaces the legacy pg_cron jobs; the ingestor owns its output mat-views.

    Lift work_mem for the refresh transaction (SET LOCAL → reverts on commit) so
    the big GROUP BY + tdigest sorts stay in RAM. The defining query spills ~320 MB
    PER PARALLEL WORKER at the 4 MB default; 512 MB keeps it in memory (~1.5 GB peak
    across workers, briefly, every 12 h). Per-view because SET LOCAL is txn-scoped
    and each REFRESH commits its own transaction."""
    for v in MATVIEWS:
        try:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL work_mem = '512MB'")
                cur.execute(f"REFRESH MATERIALIZED VIEW CONCURRENTLY {v}")
            conn.commit()
        except psycopg2.Error as e:
            conn.rollback()
            log.warning(f"refresh {v} failed: {e!r}")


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
        cur.execute(
            "CREATE INDEX IF NOT EXISTS km_positions_h3_pending_idx "
            "ON km_positions (deviceid, id) WHERE is_spike = false AND h3_ingested = false"
        )
    conn.commit()


# ── Batch processing ──────────────────────────────────────────────────────────


def process_chunk(df: pd.DataFrame, bin_cache: dict, min_speed_knots: float) -> pd.DataFrame:
    """
    Vectorized pipeline: raw km_positions chunk → aggregated stat rows.
    Returns DataFrame with columns matching UPSERT_SQL parameter order.
    """
    # ① Filter: Traccar motion flag + speed threshold (both vectorized).
    # Whitespace-tolerant: km_positions.attributes is re-serialized by the loader's
    # json.dumps as "motion": true (spaced), unlike Traccar's compact "motion":true.
    moving = df["attributes"].str.contains(r'"motion":\s*true', na=False, regex=True) & (
        df["speed"] > min_speed_knots
    )
    df = df[moving]
    if df.empty:
        return pd.DataFrame()

    # ② Speed: knots → km/h
    speed_kmh = df["speed"].to_numpy() * 1.852

    # ③ H3 cell strings at H3_RES, then convert to int64
    lat_arr = df["latitude"].to_numpy()
    lon_arr = df["longitude"].to_numpy()
    cell_strs = _latlng_to_cell(lat_arr, lon_arr)  # object array of hex strings
    h3_ints = np.array([int(c, 16) for c in cell_strs], dtype=np.int64)

    # ④ time_bin: 0-167 = dow * 24 + hour
    ft = pd.to_datetime(df["fixtime"])
    time_bins = (ft.dt.dayofweek * 24 + ft.dt.hour).to_numpy(dtype=np.int16)

    # ⑤ direction_bin: H3-aligned 12-bin assignment
    course_arr = df["course"].to_numpy(dtype=np.float64)
    dir_bins = assign_direction_bins(course_arr, cell_strs, bin_cache)

    # ⑥ Heading vectors
    course_rad = np.radians(course_arr)
    cos_h = np.cos(course_rad)
    sin_h = np.sin(course_rad)

    # ⑦ Assemble working DataFrame for groupby
    work = pd.DataFrame(
        {
            "h3_index": h3_ints,
            "time_bin": time_bins,
            "direction_bin": dir_bins,
            "device_id": df["deviceid"].to_numpy(),
            "speed_kmh": speed_kmh,
            "cos_h": cos_h,
            "sin_h": sin_h,
            "fixtime": df["fixtime"].to_numpy(),
            "pos_id": df["id"].to_numpy(),
        }
    )

    # ⑧ Intra-batch aggregation — pre-aggregate before DB upsert
    def batch_m2(x):
        # var(ddof=0) * n = Σ(xi - mean)²  = correct batch M2
        return x.var(ddof=0) * len(x) if len(x) > 1 else 0.0

    grp_keys = ["h3_index", "time_bin", "direction_bin", "device_id"]
    agg = (
        work.groupby(grp_keys, sort=False)
        .agg(
            n=("speed_kmh", "count"),
            sum_speed=("speed_kmh", "sum"),
            m2=("speed_kmh", batch_m2),
            sum_cos=("cos_h", "sum"),
            sum_sin=("sin_h", "sum"),
            lowest_fixtime=("fixtime", "min"),
            highest_fixtime=("fixtime", "max"),
            highest_pos_id=("pos_id", "max"),
            speeds=("speed_kmh", list),  # raw list for tdigest
        )
        .reset_index()
    )

    return agg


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
WHERE deviceid = %s AND is_spike = false AND h3_ingested = false
ORDER BY id ASC
LIMIT %s
"""

# Mark a fetched batch consumed. The fetch is the lowest-N pending by id, so [lo, hi] covers
# exactly that batch; the is_spike/h3_ingested guards keep it to clean, not-yet-marked rows
# (un-despiked NULLs in the range stay pending). Runs in the upsert's tx so a crash can't
# leave rows upserted-but-unmarked → double count on re-fetch.
MARK_SQL = """
UPDATE km_positions SET h3_ingested = true
WHERE deviceid = %s AND id >= %s AND id <= %s AND is_spike = false AND h3_ingested = false
"""


def _ingest_chunk(
    conn,
    df_raw: pd.DataFrame,
    bin_cache: dict,
    device_id: int,
    lo_id: int,
    hi_id: int,
    min_speed_knots: float,
) -> int:
    """Upsert one fetched chunk AND mark its rows h3_ingested in the SAME transaction, so a
    crash can't leave rows upserted-but-unmarked (→ double count on re-fetch). Marks even
    when the chunk filters to no cells, so filtered rows never re-fetch. Returns the count
    of aggregated stat rows written."""
    agg = process_chunk(df_raw, bin_cache, min_speed_knots)
    records = (
        [
            (
                int(row.h3_index),
                int(row.time_bin),
                int(row.direction_bin),
                int(row.device_id),
                row.lowest_fixtime,
                row.highest_fixtime,
                int(row.highest_pos_id),
                int(row.n),
                float(row.sum_speed),
                float(row.m2),
                float(row.sum_cos),
                float(row.sum_sin),
                row.speeds,  # float list → tdigest_add(NULL, %s::float8[], 100)
            )
            for row in agg.itertuples(index=False)
        ]
        if not agg.empty
        else []
    )
    with conn.cursor() as cur:
        if records:
            psycopg2.extras.execute_values(
                cur,
                UPSERT_SQL,
                records,
                template=UPSERT_TEMPLATE,
                page_size=1000,
            )
        cur.execute(MARK_SQL, (device_id, lo_id, hi_id))
    conn.commit()
    return len(agg)


def snapshot_settings(conn):
    """Read the fuposta.* LIVE runtime knobs from km_settings, falling back to the env defaults.
    Re-read on the devscan cadence so an admin edit takes effect within DEVSCAN_S, no restart.
    min_speed_kmh is deliberately NOT here — it is startup-pinned (see startup_min_speed_knots)."""
    with conn.cursor() as cur:
        cur.execute("SELECT key, value FROM km_settings WHERE key LIKE 'fuposta.%%'")
        s = {k: v for k, v in cur.fetchall()}
    conn.commit()
    return {
        "refresh_s": float(s.get("fuposta.refresh_seconds", REFRESH_S)),
    }


def startup_min_speed_knots(conn):
    """Read the h3-ingestion speed floor ONCE, at process start. Unlike refresh_seconds this is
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

    conn = psycopg2.connect(**DB_CONFIG)
    apply_schema(conn)

    cursors = get_cursors(conn)  # {device_id -> last_pos_id}
    log.info(f"Resuming {len(cursors)} per-device cursor(s)")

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
    last_refresh = 0.0
    last_devscan = 0.0
    devices: list = []
    # Seed from env default; the first devscan (fires on iteration 1) does the guarded
    # km_settings read inside the loop, so a not-yet-bootstrapped table can't crash startup.
    settings = {"refresh_s": REFRESH_S}

    while not _stop:
        try:
            # Refresh the device list periodically so newly enabled devices get
            # picked up, and opted-out ones are purged (cells + cursor).
            if time.time() - last_devscan > DEVSCAN_S:
                devices = get_device_ids(conn)
                for dev in reconcile_dropped(conn, cursors, set(devices)):
                    cursors.pop(dev, None)
                settings = snapshot_settings(conn)
                last_devscan = time.time()

            heartbeat(conn, len(devices))

            # One chunk per device, round-robin — a single big backfilling device
            # can't starve the others' live edge.
            did_work = False
            for device_id in devices:
                if _stop:
                    break
                # Fetch a batch of not-yet-ingested clean rows (any order). Commit the read
                # immediately — an open SELECT across the sleep holds ACCESS SHARE on
                # km_positions and blocks the loader's bootstrap ALTER TABLE → deadlock.
                with conn.cursor() as cur:
                    cur.execute(FETCH_SQL, (device_id, CHUNK_SIZE))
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
                n_agg = _ingest_chunk(
                    conn, df_raw, bin_cache, device_id, lo_id, hi_id, min_speed_knots
                )
                advance_cursor(conn, device_id, hi_id)  # presence marker for reconcile_dropped
                cursors[device_id] = hi_id

                chunks_done += 1
                rows_done += len(df_raw)
                log.info(
                    f"dev={device_id} chunk={chunks_done:4d} | raw={len(df_raw):6d} "
                    f"h3cells={n_agg:5d} | id={lo_id}..{hi_id} "
                    f"| {(time.perf_counter() - t0) * 1000:.0f}ms | cache={len(bin_cache)} cells"
                )

            # Refresh the read-side rollups on cadence (during long backfills and idle).
            if time.time() - last_refresh > settings["refresh_s"]:
                refresh_views(conn)
                last_refresh = time.time()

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
                try:
                    conn = psycopg2.connect(**DB_CONFIG)
                    log.info("Reconnected to database")
                except Exception as ce:
                    log.error(f"Reconnect failed: {ce!r}")
            time.sleep(SLEEP_S)
            continue

    log.info(f"Stopped cleanly (total rows={rows_done}, chunks={chunks_done})")
    conn.close()


if __name__ == "__main__":
    main()
