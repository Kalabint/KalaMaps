#!/usr/bin/env python3
"""
H3 Stats Ingestor v2 (line-hex, km_pruned-sourced)
==================================================
Thin driver around the SQL engine (ingestor.sql): per enabled (server,device),
round-robin, call km_h3_v2_ingest_chunk(server, device, chunk, mode) — which does the
line-hex aggregation, upserts km_h3_agg_v2 (+ km_h3_stats_v2 in heavy) and the coarse
pre-rolls, and advances the km_pruned id cursor (system_cursors, worker 'h3_v2') in one
transaction. All compute lives in SQL; this process is scheduling + liveness only.

vs v1 (ingestor.py): sources km_pruned (post-despike) instead of km_positions, a plain
max-id cursor instead of the h3_ingested row marker (space reclaimed), true line-hex
occupancy instead of point-per-cell, and NO ingest-time speed floor — the low-speed cut
is a read-time filter on the time-weighted tdigest now.

Environment:
    POSTGRES_DB / USER / PASSWORD / HOST / PORT   (KM_DB overrides dbname)
    INGESTOR_CHUNK_SIZE   (default 50000)
    INGESTOR_SLEEP_S      (default 5 — sleep when all devices are caught up)
    INGESTOR_H3_MODE      (startup fallback; km_settings fuposta.h3_mode is live)
    INGESTOR_DEVSCAN_S    (default 30 — device-list + settings refresh cadence)
"""

import logging
import os
import signal
import time

import psycopg2
import psycopg2.extras

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("ingestor_v2")

# ── Configuration ─────────────────────────────────────────────────────────────

DB_CONFIG = {
    "dbname": os.environ.get("KM_DB", os.environ.get("POSTGRES_DB", "kalamaps_db")),
    "user": os.environ.get("POSTGRES_USER", "kalamaps_user"),
    "password": os.environ.get("POSTGRES_PASSWORD", "change_me_db_password"),
    "host": os.environ.get("POSTGRES_HOST", "kalamaps_postgis"),
    "port": int(os.environ.get("POSTGRES_PORT", "5432")),
}

CHUNK_SIZE = int(os.environ.get("INGESTOR_CHUNK_SIZE", 50_000))
SLEEP_S = float(os.environ.get("INGESTOR_SLEEP_S", 5.0))
RECONNECT_BASE_S = float(os.environ.get("INGESTOR_RECONNECT_BASE_S", 5))
RECONNECT_MAX_S = float(os.environ.get("INGESTOR_RECONNECT_MAX_S", 30))
H3_MODE_DEFAULT = os.environ.get("INGESTOR_H3_MODE", "light")
DEVSCAN_S = float(os.environ.get("INGESTOR_DEVSCAN_S", 30))

WORKER_NAME = "h3_v2"  # system_cursors key — MUST match ingestor.sql's hardcoded name
KM_WORKER_NAME = "fuposta-ingestor"  # heartbeat row in km_workers (System tab liveness)
KM_WORKER_VERSION = "0.3.0"
HEARTBEAT_TICK_S = 60  # System tab: alive = age < 3*tick_s

_SQL_FILES = [  # applied in order at startup; all idempotent
    "ingestor_schema.sql",  # v1 tables (v2 tables are LIKE them) + shared cursor/settings DDL
    "ingestor_prerolls.sql",  # coarse pre-roll tables + full-build function
    "ingestor.sql",  # v2 tables + chunk engine + rebuild driver
]

# ── Graceful shutdown ─────────────────────────────────────────────────────────

_stop = False


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — will stop after current chunk")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def _sleep_interruptible(secs):
    for _ in range(int(secs)):
        if _stop:
            return
        time.sleep(1)


def connect_with_retry():
    """psycopg2.connect, but a down DB is not fatal: retry in-process with backoff
    (capped) instead of crashing — start.sh would turn a crash into a container
    restart cycle. A non-DB crash still propagates and restarts the container."""
    delay = RECONNECT_BASE_S
    while not _stop:
        try:
            return psycopg2.connect(**DB_CONFIG)
        except psycopg2.Error as e:
            log.error(f"DB unreachable ({e!r}) — retrying in {delay:.0f}s")
            _sleep_interruptible(delay)
            delay = min(delay * 2, RECONNECT_MAX_S)
    return None


# ── Database helpers ──────────────────────────────────────────────────────────


def apply_schema(conn):
    base = os.path.dirname(__file__)
    with conn.cursor() as cur:
        for name in _SQL_FILES:
            with open(os.path.join(base, name)) as f:
                cur.execute(f.read())
    conn.commit()
    log.info(f"Schema applied ({', '.join(_SQL_FILES)})")


def wait_for_source_table(conn, table: str = "km_pruned"):
    """Block until the source table exists (the pruner bootstraps km_pruned)."""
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


def get_device_ids(conn) -> list:
    """The DESIRED h3 set: enabled, non-disabled devices as (server_id, device_id)."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT server_id, device_id FROM km_devices "
            "WHERE h3_enabled AND NOT disabled ORDER BY server_id, device_id"
        )
        ids = [(str(s), int(d)) for s, d in cur.fetchall()]
    conn.commit()
    return ids


def get_cursors(conn) -> dict:
    """{(server_id, device_id) -> last_pos_id} for worker 'h3_v2' (presence for reconcile)."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT server_id, device_id, last_pos_id FROM system_cursors WHERE worker_name = %s",
            (WORKER_NAME,),
        )
        out = {(str(s), int(d)): int(p) for s, d, p in cur.fetchall()}
    conn.commit()
    return out


def heartbeat(conn, enabled_count: int, mode: str):
    """Liveness beacon to km_workers (LIVENESS only; data-lag is derived webservice-side).
    Best-effort: a not-yet-bootstrapped km_workers must not kill the ingestor."""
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
                            "engine": "v2 line-hex (km_pruned)",
                        }
                    ),
                ),
            )
        conn.commit()
    except psycopg2.Error:
        conn.rollback()


def snapshot_settings(conn):
    """Read fuposta.h3_mode live from km_settings (devscan cadence, no restart needed)."""
    with conn.cursor() as cur:
        cur.execute("SELECT value FROM km_settings WHERE key = 'fuposta.h3_mode'")
        row = cur.fetchone()
    conn.commit()
    mode = row[0] if row else H3_MODE_DEFAULT
    if mode not in ("heavy", "light"):
        mode = "light"
    return {"h3_mode": mode}


def do_mode_switch(conn, old_mode: str, new_mode: str):
    """Apply an h3_mode flip. v2 cursor semantics differ from v1's row marker:
    - heavy → light: drop the fine head ONLY. km_h3_agg_v2 + pre-rolls stay current
      (heavy always derives them), and the cursors MUST stay — in v2 the cursor is the
      ingest progress, clearing it without truncating agg would double-count. Instant.
    - light → heavy: the fine head needs full history, and everything folds from the
      same cursor — so truncate ALL v2 tables + cursors and re-ingest from km_pruned
      in heavy. The heatmap empties during the rebuild (same caveat as v1)."""
    log.warning(f"h3_mode switch: {old_mode} -> {new_mode}")
    with conn.cursor() as cur:
        if old_mode == "heavy" and new_mode == "light":
            cur.execute("TRUNCATE km_h3_stats_v2")
            log.warning("heavy→light: dropped fine head; agg + pre-rolls + cursors kept (instant)")
        elif old_mode == "light" and new_mode == "heavy":
            cur.execute(
                "TRUNCATE km_h3_stats_v2, km_h3_agg_v2, km_h3_agg_all_v2, km_h3_agg_by_dir_v2"
            )
            cur.execute("DELETE FROM system_cursors WHERE worker_name = %s", (WORKER_NAME,))
            log.warning("light→heavy: truncated v2 tables + cursors; full re-ingest will rebuild")
        else:
            log.warning(f"no-op switch (modes unchanged or unknown): {old_mode} -> {new_mode}")
    conn.commit()


def reconcile_dropped(conn, cursors: dict, desired: set, mode: str):
    """Purge (server,device) pairs that left the desired h3 set.
    - heavy: delete the pair's km_h3_stats_v2 rows + cursor.
    - light: agg is device-blind — stop ingest (clear cursor) and warn; a rebuild
      clears the residual contribution.
    Returns the purged pairs (caller prunes its in-memory cursor map)."""
    stale = set(cursors) - desired
    for server_id, dev in stale:
        with conn.cursor() as cur:
            if mode == "heavy":
                cur.execute(
                    "DELETE FROM km_h3_stats_v2 WHERE server_id = %s AND device_id = %s",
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
                "but its historical contribution remains in km_h3_agg_v2 (device-blind). "
                "Run a fuposta.rebuild to clear it."
            )
    return stale


# ── Main loop ─────────────────────────────────────────────────────────────────


def main():
    log.info(f"Ingestor v2 starting | CHUNK={CHUNK_SIZE} engine=line-hex source=km_pruned")

    conn = connect_with_retry()
    if conn is None:
        return
    apply_schema(conn)

    if not wait_for_source_table(conn):
        conn.close()
        return

    cursors = get_cursors(conn)
    log.info(f"Resuming {len(cursors)} per-(server,device) cursor(s)")

    chunks_done = 0
    rows_seen = 0
    last_devscan = 0.0
    devices: list = []
    settings = {"h3_mode": H3_MODE_DEFAULT}
    current_mode = H3_MODE_DEFAULT

    while not _stop:
        try:
            if time.time() - last_devscan > DEVSCAN_S:
                devices = get_device_ids(conn)
                for key in reconcile_dropped(conn, cursors, set(devices), current_mode):
                    cursors.pop(key, None)
                settings = snapshot_settings(conn)
                if settings["h3_mode"] != current_mode:
                    do_mode_switch(conn, current_mode, settings["h3_mode"])
                    current_mode = settings["h3_mode"]
                    cursors = get_cursors(conn)  # switch may have cleared them
                last_devscan = time.time()

            heartbeat(conn, len(devices), current_mode)

            # One chunk per device, round-robin — a single big backfilling device
            # can't starve the others' live edge. All compute + cursor advance is
            # inside km_h3_v2_ingest_chunk; the commit here makes it durable.
            did_work = False
            for server_id, device_id in devices:
                if _stop:
                    break
                t0 = time.perf_counter()
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT groups_upserted, new_cursor FROM km_h3_v2_ingest_chunk(%s, %s, %s, %s)",
                        (server_id, device_id, CHUNK_SIZE, current_mode),
                    )
                    groups, new_cursor = cur.fetchone()
                conn.commit()
                prev = cursors.get((server_id, device_id), 0)
                cursors[(server_id, device_id)] = int(new_cursor)
                if groups == 0 and int(new_cursor) == prev:
                    continue

                did_work = True
                chunks_done += 1
                rows_seen += min(CHUNK_SIZE, max(int(new_cursor) - prev, 0))
                log.info(
                    f"server={server_id} dev={device_id} chunk={chunks_done:4d} | "
                    f"groups={groups:6d} | cursor={prev}..{new_cursor} "
                    f"| {(time.perf_counter() - t0) * 1000:.0f}ms | mode={current_mode}"
                )

            if not did_work:
                log.debug(f"All devices caught up — sleeping {SLEEP_S}s")
                time.sleep(SLEEP_S)

        except psycopg2.Error as e:
            # One DB hiccup must not kill the ingestor — recover and keep streaming.
            log.error(f"DB error: {e!r} — recovering in {SLEEP_S}s")
            try:
                conn.rollback()
            except Exception:
                pass
            if conn.closed:
                conn = connect_with_retry()
                if conn is None:
                    break
                log.info("Reconnected to database")
            else:
                _sleep_interruptible(SLEEP_S)
            continue

    log.info(f"Stopped cleanly (chunks={chunks_done}, ~rows={rows_seen})")
    if conn is not None:
        conn.close()


if __name__ == "__main__":
    main()
