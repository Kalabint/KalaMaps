#!/usr/bin/env python3
"""
H3 Stats Ingestor v2 (line-hex, km_pruned-sourced)
==================================================
Thin driver around the SQL engine (ingestor.sql): per enabled (server,device),
continuously (one in-flight chunk per device, no pass barrier), call
km_h3_ingest_chunk(server, device, chunk, mode) — which does the line-hex
aggregation, upserts km_h3_agg (+ km_h3_stats in heavy) and the coarse pre-rolls, adds
the chunk to the device's hour rows (km_device_hour_cells: cells and fingerprint), and
advances the cursor (system_cursors, worker 'h3': the last bead's fixtime and id, walked
forward in time) in one transaction.
All compute lives in SQL; this process is scheduling + liveness only.

vs v1 (ingestor.py): sources km_pruned (post-despike) instead of km_positions, a plain
cursor instead of the h3_ingested row marker (space reclaimed), true line-hex
occupancy instead of point-per-cell, and NO ingest-time speed floor — the low-speed cut
is a read-time filter on the time-weighted tdigest now.

Environment:
    POSTGRES_DB / USER / PASSWORD / HOST / PORT   (KM_DB overrides dbname)
    INGESTOR_CHUNK_SIZE   (default 50000)
    INGESTOR_STALL_S      (default 900 — a chunk or queue batch this old shows as stalled)
    INGESTOR_SLEEP_S      (default 5 — sleep when all devices are caught up)
    INGESTOR_H3_MODE      (startup fallback; km_settings fuposta.h3_mode is live)
    INGESTOR_DEVSCAN_S    (default 30 — device-list + settings refresh cadence)
    INGESTOR_WORKERS      (default 4, min 1 — devices ingested concurrently, one DB connection each)
    INGESTOR_CHECK_RECENT_S (default 600 — the last INGESTOR_CHECK_RECENT_DAYS checked for changes)
    INGESTOR_CHECK_ALL_S  (default 86400 — the whole history checked for changes)
    INGESTOR_RECOMPUTE_BUDGET_S (default 20 — time per maintenance pass for queueing changed hours)
    INGESTOR_CHANGED_QUEUE (default 500 — more changed hours than this go to the cell queue)
    INGESTOR_TODO_BATCH   (default 343, a res-6 cell's res-9 cells — most entries per queue step)
    INGESTOR_QUEUE_WORKERS (default 2 — pool workers that also work the cell queue)

Several ingestor instances may run against one database: chunks serialize per device
(try-lock: a busy device is skipped), remakes lock res-6 regions, a queue claim takes the
region's lock before it takes an entry (a region another worker holds is passed over) and
then claims with SKIP LOCKED — entries queued outside a rules change first, a rules change's
remake in the random order its regions drew — and a rules change is prepared by one instance
under a session lock.
"""

import json
import logging
import os
import random
import signal
import socket
import sys
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timedelta, timezone

import psycopg2
import psycopg2.errors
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
    # A wait for a lock ends in an error the loop recovers from, instead of a silent hang;
    # a transaction left open by mistake is ended instead of holding its locks.
    # No JIT: the statements inside the SQL functions are costed as if they read the whole
    # history, so a tick of one bead compiled for 1 s to run for 10 ms; chunks and remakes
    # spend their time inside PostGIS and h3, where it gains nothing.
    "options": "-c lock_timeout=120s -c idle_in_transaction_session_timeout=600s -c jit=off",
}

CHUNK_SIZE = int(os.environ.get("INGESTOR_CHUNK_SIZE", 50_000))
# A chunk or queue batch running longer than this shows as stalled on the panel's Workers row.
STALL_S = float(os.environ.get("INGESTOR_STALL_S", 900))
SLEEP_S = float(os.environ.get("INGESTOR_SLEEP_S", 5.0))
RECONNECT_BASE_S = float(os.environ.get("INGESTOR_RECONNECT_BASE_S", 5))
RECONNECT_MAX_S = float(os.environ.get("INGESTOR_RECONNECT_MAX_S", 30))
H3_MODE_DEFAULT = os.environ.get("INGESTOR_H3_MODE", "light")
DEVSCAN_S = float(os.environ.get("INGESTOR_DEVSCAN_S", 30))
WORKERS = max(1, int(os.environ.get("INGESTOR_WORKERS", 4)))
DEADLOCK_RETRIES = (
    5  # per chunk call; a chunk is one tx incl. its cursor advance, so a retry is exact
)
# Hours the archive changed in after the statistics took them in (a pruner repair, a late
# upload, beads deleted) are found by their fingerprint and recomputed (km_h3_recompute).
# The newest days, where late uploads land, are checked often; the whole history daily.
CHECK_RECENT_S = float(os.environ.get("INGESTOR_CHECK_RECENT_S", 600))
CHECK_RECENT_DAYS = float(os.environ.get("INGESTOR_CHECK_RECENT_DAYS", 2))
CHECK_ALL_S = float(os.environ.get("INGESTOR_CHECK_ALL_S", 86400))
RECOMPUTE_BUDGET_S = float(os.environ.get("INGESTOR_RECOMPUTE_BUDGET_S", 20))
QUEUE_HOURS_PER_CALL = 24  # changed hours per km_h3_queue_changed call (one transaction)
# Beyond this many changed hours at once, their cells go to the queue and are remade for
# every hour of the day, each once, instead of hour by hour.
CHANGED_QUEUE = int(os.environ.get("INGESTOR_CHANGED_QUEUE", 500))
# The queue (km_h3_todo: a device that left, a rules change) is worked off this many res-9
# cells per transaction, the stored rows serving meanwhile.
TODO_BATCH = int(os.environ.get("INGESTOR_TODO_BATCH", 343))
QUEUE_WORKERS = max(0, int(os.environ.get("INGESTOR_QUEUE_WORKERS", 2)))
QUEUE_KEYS = [("queue", str(i)) for i in range(QUEUE_WORKERS)]  # pool slots for the queue
FILL_KEY = ("fill", "by_hour")  # pool slot for the first fill of km_h3_agg_by_hour

WORKER_NAME = "h3"  # system_cursors key — MUST match ingestor.sql's hardcoded name
KM_WORKER_NAME = "fuposta-ingestor"  # heartbeat row in km_workers (System tab liveness)
KM_WORKER_VERSION = "0.4.0"
HEARTBEAT_TICK_S = 60  # System tab: alive = age < 3*tick_s

# fuposta.rebuild: wipe ALL derived h3 state (agg tables + cursors) in one transaction;
# the live scheduler then re-ingests every desired device from km_pruned. Manual only;
# a device leaving the set goes through reconcile_dropped.
REBUILD_JOB_KIND = "fuposta.rebuild"
DERIVED_TABLES = (
    "km_h3_stats, km_h3_agg, km_h3_agg_all, km_h3_agg_by_dir, km_h3_agg_by_hour, "
    "km_device_hour_cells, km_h3_jumps, km_h3_todo, km_h3_todo_failed, km_h3_todo_episode, "
    "km_h3_prep"
)

# The rules the stored statistics were made with (segment classes, what each books, the
# bearing). A change makes the stored rows wrong as a whole, so the ingestor compares this
# with the version the tables carry (a comment on km_h3_agg) and, when they differ, merges
# the new rules in cell by cell (start_rolling), the stored rows serving meanwhile. Raise it
# with every change of those rules.
#   2: gaps book nothing, a dwell books its own speed, bearings on the sphere, a move's time
#      shared by length, one cursor walking forward in time for the statistics and the hour
#      rows, crossed cells.
#   3: direction bins from each cell's own geometry (km_dir_bins): one per neighbour and one per
#      corner, ids local to the cell; the roll-ups take bins into the parent's through their
#      bearing.
RULES_VERSION = "3"

# The h3_mode the stored statistics were built with is a comment on km_h3_stats ("mode heavy"):
# a TRUNCATE leaves it and a pg_dump carries it. A restart compares the setting with it, so
# only a real switch empties tables.
MODES = ("light", "heavy")

_SQL_FILES = [  # applied in order at startup; all idempotent
    "migrations.sql",  # an older database to the current shape; first, so the files below find it current
    "ingestor_schema.sql",  # v1 tables (v2 tables are LIKE them) + shared cursor/settings DDL
    "ingestor_prerolls.sql",  # coarse pre-roll tables + full-build function
    "ingestor.sql",  # v2 tables + chunk engine + rebuild driver
    "cell_discovery.sql",  # km_device_hour_cells (Pulse "explored", fingerprint), written by the ingest
]
# Other services' tables read by the LANGUAGE sql functions above: km_pruned (pruner),
# km_devices (webservice). tests/test_source_tables.py keeps this list complete.
SOURCE_TABLES = ("km_pruned", "km_devices")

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


# The schema waits at most this long for a lock, then rolls back and tries again: a schema
# step waiting behind a long reader would queue every later reader of that table behind it.
SCHEMA_LOCK_TIMEOUT = "5s"


def _apply_sql(conn, texts):
    """Run the schema texts in one transaction under a lock timeout; on a busy lock or a
    deadlock (a crashed predecessor's query may still run), roll back and retry."""
    attempt = 0
    while True:
        attempt += 1
        try:
            with conn.cursor() as cur:
                cur.execute(f"SET LOCAL lock_timeout = '{SCHEMA_LOCK_TIMEOUT}'")
                # One query: a migrations file without a step is only comments, which
                # alone is an empty query and an error.
                cur.execute("\n;\n".join(texts))
            conn.commit()
            return
        except (psycopg2.errors.LockNotAvailable, psycopg2.errors.DeadlockDetected) as e:
            conn.rollback()
            log.warning(f"schema: {type(e).__name__}, try {attempt} — again in 5 s")
            time.sleep(5)


def apply_schema(conn):
    base = os.path.dirname(__file__)
    texts = []
    for name in _SQL_FILES:
        with open(os.path.join(base, name)) as f:
            texts.append(f.read())
    _apply_sql(conn, texts)
    log.info(f"Schema applied ({', '.join(_SQL_FILES)})")


def table_exists(conn, table: str) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass(%s) IS NOT NULL", (table,))
        present = cur.fetchone()[0]
    conn.commit()
    return bool(present)


def stats_empty(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT NOT EXISTS (SELECT 1 FROM km_h3_agg)")
        empty = cur.fetchone()[0]
    conn.commit()
    return bool(empty)


def wait_for_source_table(conn, table: str):
    """Block until another service has created `table`; logs when the wait starts and ends."""
    waiting = False
    while not _stop:
        with conn.cursor() as cur:
            cur.execute("SELECT to_regclass(%s)", (table,))
            present = cur.fetchone()[0] is not None
        conn.commit()
        if present:
            if waiting:
                log.info(f"Source table {table} present")
            return True
        if not waiting:
            log.info(f"Source table {table} not present yet — waiting")
            waiting = True
        time.sleep(SLEEP_S)
    return False


def wait_for_source_tables(conn) -> bool:
    """Before the schema: its LANGUAGE sql functions read these, and Postgres checks a SQL
    function's body at CREATE time, so on a fresh volume the schema fails until they exist."""
    return all(wait_for_source_table(conn, t) for t in SOURCE_TABLES)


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


def get_cursors(conn, worker_name: str = WORKER_NAME) -> dict:
    """{(server_id, device_id) -> last_pos_id} for a worker (presence for reconcile)."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT server_id, device_id, last_pos_id FROM system_cursors WHERE worker_name = %s",
            (worker_name,),
        )
        out = {(str(s), int(d)): int(p) for s, d, p in cur.fetchall()}
    conn.commit()
    return out


def heartbeat(conn, enabled_count: int, mode: str, busy: dict):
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
                            **busy,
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
    return {"h3_mode": row[0] if row else H3_MODE_DEFAULT}  # as set, may be unknown


def built_mode(mark, has_stats: bool, has_agg: bool, setting) -> str:
    """The mode the stored statistics count as built with. mark is the recorded one (None:
    none), has_stats / has_agg whether km_h3_stats / km_h3_agg hold a row. A setting that
    differs from the result is carried out as a switch, so an unknown mark yields a known
    setting: nothing is emptied on the strength of a value nobody understands."""
    if mark in MODES:
        return mark
    if mark is not None and setting in MODES:
        return setting
    if has_stats:  # only heavy fills it
        return "heavy"
    if has_agg:
        return "light"
    return setting if setting in MODES else "light"


def set_mode_mark(cur, mode: str):
    """Record the built mode in the caller's transaction."""
    if mode not in MODES:
        raise ValueError(f"unknown h3_mode {mode!r}")
    cur.execute(f"COMMENT ON TABLE km_h3_stats IS 'mode {mode}'")


def load_mode(conn) -> str:
    """The mode the stored statistics were built with; without a usable mark it is judged
    by what is stored and recorded."""
    setting = snapshot_settings(conn)["h3_mode"]
    with conn.cursor() as cur:
        cur.execute(
            "SELECT obj_description('km_h3_stats'::regclass, 'pg_class'), "
            "EXISTS (SELECT 1 FROM km_h3_stats), EXISTS (SELECT 1 FROM km_h3_agg)"
        )
        note, has_stats, has_agg = cur.fetchone()
        mark = None if note is None else note.removeprefix("mode ")
        mode = built_mode(mark, has_stats, has_agg, setting)
        if mode != mark:
            set_mode_mark(cur, mode)
            log.info(f"h3_mode of the stored statistics: {mode} recorded (was {note!r})")
    conn.commit()
    return mode


def do_mode_switch(conn, old_mode: str, new_mode: str):
    """Apply an h3_mode flip. v2 cursor semantics differ from v1's row marker:
    - heavy → light: drop the fine head ONLY. km_h3_agg + pre-rolls stay current
      (heavy always derives them), and the cursors MUST stay — in v2 the cursor is the
      ingest progress, clearing it without truncating agg would double-count. Instant.
    - light → heavy: the fine head needs full history, and everything folds from the
      same cursor — so truncate ALL v2 tables + cursors and re-ingest from km_pruned
      in heavy. The heatmap empties during the rebuild (same caveat as v1).
    The mode mark commits with the switch, so it never disagrees with the tables."""
    log.warning(f"h3_mode switch: {old_mode} -> {new_mode}")
    with conn.cursor() as cur:
        if old_mode == "heavy" and new_mode == "light":
            cur.execute("TRUNCATE km_h3_stats")
            set_mode_mark(cur, new_mode)
            log.warning("heavy→light: dropped fine head; agg + pre-rolls + cursors kept (instant)")
        elif old_mode == "light" and new_mode == "heavy":
            cur.execute(f"TRUNCATE {DERIVED_TABLES}")
            cur.execute("DELETE FROM system_cursors WHERE worker_name = %s", (WORKER_NAME,))
            set_mode_mark(cur, new_mode)
            log.warning("light→heavy: truncated v2 tables + cursors; full re-ingest will rebuild")
        else:
            log.warning(f"no-op switch (modes unchanged or unknown): {old_mode} -> {new_mode}")
    conn.commit()


# ── Pre-roll reconcile ────────────────────────────────────────────────────────

# Every point in km_h3_agg appears exactly once in each rollup: the res-2 slice of
# km_h3_agg_all and the whole of km_h3_agg_by_dir are both complete partitions of the
# same points. So all three sums are equal, exactly, or the rollups are wrong.
_PREROLL_SUMS_SQL = """
    SELECT (SELECT coalesce(sum(n), 0) FROM km_h3_agg),
           (SELECT coalesce(sum(n), 0) FROM km_h3_agg_all WHERE resolution = 2),
           (SELECT coalesce(sum(n), 0) FROM km_h3_agg_by_dir)
"""

# The hour rollup is compared only once it is filled: its res-2 slice is a partition too.
_BY_HOUR_SUM_SQL = """
    SELECT obj_description('km_h3_agg_by_hour'::regclass, 'pg_class'),
           (SELECT coalesce(sum(n), 0) FROM km_h3_agg_by_hour WHERE resolution = 2),
           (SELECT coalesce(sum(n), 0) FROM km_h3_agg_all WHERE resolution = 2)
"""


def reconcile_by_hour(conn):
    """A filled km_h3_agg_by_hour that disagrees with km_h3_agg_all, which reconcile_prerolls
    has just held against km_h3_agg, loses its 'ready' mark: the map reads km_h3_agg again and
    the fill makes it anew in the background. (An unfilled one needs nothing here.)"""
    with conn.cursor() as cur:
        cur.execute(_BY_HOUR_SUM_SQL)
        note, by_hour, all_hours = cur.fetchone()
        if note == "ready" and by_hour != all_hours:
            log.warning(
                f"hour rollup DIVERGED: {by_hour} points, km_h3_agg_all {all_hours}; filling again"
            )
            cur.execute("COMMENT ON TABLE km_h3_agg_by_hour IS NULL")
    conn.commit()


def _preroll_sums(cur) -> tuple[int, int, int]:
    cur.execute(_PREROLL_SUMS_SQL)
    return cur.fetchone()


def reconcile_prerolls(conn):
    """Rebuild the coarse pre-rolls if they no longer agree with the fine table.

    km_h3_agg and the pre-rolls (km_h3_agg_all, km_h3_agg_by_dir) are maintained
    INCREMENTALLY and in lockstep by the ingest path — km_h3_ingest_chunk upserts all
    three from the same chunk. So anything that changes km_h3_agg WITHOUT going through
    that path leaves the rollups derived from the table's previous contents. Restoring
    km_h3_agg from a pg_dump is exactly such an operation, and it is silent: no error, no
    failed health check, both tables still non-empty. The map simply serves a different
    picture at coarse zoom than at fine zoom.

    The rollups are additive (n, t, sum_speed, m2, tdigests), so they never converge back
    on their own: later ingest keeps adding increments on top of the stale base and the
    divergence is permanent. It has to be detected and repaired, and the invariant above
    detects it exactly. km_h3_build_prerolls() reconstructs them from km_h3_agg alone, so
    the repair is always safe — it cannot lose anything the fine table still has.

    (A real incident: a restore left the rollups holding a small fraction of the points — a
    247x understatement at every zoom below the fine one, noticed only by the map looking
    empty.)
    """
    with conn.cursor() as cur:
        fine, roll_all, roll_dir = _preroll_sums(cur)
        if fine == roll_all == roll_dir:
            log.info(f"pre-rolls reconcile: ok ({fine} points)")
            return

        log.warning(
            "pre-rolls DIVERGED from km_h3_agg — rebuilding from the fine table. "
            f"km_h3_agg={fine} km_h3_agg_all(res2)={roll_all} km_h3_agg_by_dir={roll_dir}. "
            "Something changed km_h3_agg outside the ingest path (a restore?); the rollups "
            "are incremental, so they cannot recover on their own."
        )
        started = time.time()
        cur.execute("SELECT km_h3_build_prerolls()")
        conn.commit()

        fine, roll_all, roll_dir = _preroll_sums(cur)
        if fine == roll_all == roll_dir:
            log.warning(f"pre-rolls rebuilt: {fine} points, {time.time() - started:.0f}s elapsed")
        else:
            # Not reachable from a stale rollup — the rebuild is a pure function of
            # km_h3_agg. If it fires, the fine table itself changed under us, or
            # km_h3_build_prerolls no longer matches the invariant.
            log.error(
                "pre-rolls STILL diverged after rebuild — the invariant or the build "
                f"function is wrong. km_h3_agg={fine} km_h3_agg_all(res2)={roll_all} "
                f"km_h3_agg_by_dir={roll_dir}"
            )
    conn.commit()


# ── fuposta.rebuild job (km_jobs) ─────────────────────────────────────────────


def enqueue_rebuild(conn, reason: str):
    """Queue a global fuposta.rebuild (params {}), deduplicated: never a second row
    while one is queued/running (the webservice createJob applies the same rule).
    System-initiated -> requested_by NULL."""
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO km_jobs (kind, params)
               SELECT %s, '{}'::jsonb
               WHERE NOT EXISTS (SELECT 1 FROM km_jobs
                                 WHERE kind = %s AND status IN ('queued', 'running'))
               RETURNING id""",
            (REBUILD_JOB_KIND, REBUILD_JOB_KIND),
        )
        row = cur.fetchone()
    conn.commit()
    if row:
        log.warning(f"queued {REBUILD_JOB_KIND} job #{row[0]} ({reason})")
    else:
        log.info(f"{REBUILD_JOB_KIND} already queued/running ({reason}) — not re-queued")
    return row[0] if row else None


def claim_rebuild_job(conn):
    """Claim the oldest queued fuposta.rebuild (FOR UPDATE SKIP LOCKED — same pattern
    as the pruner's claim_job). Returns job id or None."""
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE km_jobs SET status='running', worker=%s, started_at=now()
               WHERE id = (SELECT id FROM km_jobs
                           WHERE kind = %s AND status='queued'
                           ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id""",
            (f"{KM_WORKER_NAME}@{socket.gethostname()}", REBUILD_JOB_KIND),
        )
        row = cur.fetchone()
    conn.commit()
    return row[0] if row else None


def finish_job(conn, job_id, status, result: dict):
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE km_jobs SET status=%s, finished_at=now(), result=%s WHERE id=%s",
            (status, json.dumps(result), job_id),
        )
    conn.commit()


def rules_state(conn):
    """(version, state) the stored statistics carry: the rules they were made with, and
    "done", "rolling" (a merge of these rules under way) or "preparing" (one instance is
    setting the merge up); (None, "done") when nothing is recorded."""
    with conn.cursor() as cur:
        cur.execute("SELECT obj_description('km_h3_agg'::regclass, 'pg_class')")
        row = cur.fetchone()
    conn.commit()
    words = ((row[0] if row else None) or "").split()
    if len(words) < 2 or words[0] != "rules":
        return None, "done"
    return words[1], words[2] if len(words) > 2 and words[2] in ("rolling", "preparing") else "done"


def set_rules(conn, state: str):
    with conn.cursor() as cur:
        note = f"rules {RULES_VERSION}" + ("" if state == "done" else f" {state}")
        cur.execute(f"COMMENT ON TABLE km_h3_agg IS '{note}'")
    conn.commit()


def prepare_rules(conn, queue_existed: bool):
    """At start, under a session lock so one instance at a time: statistics made with other
    rules get the new rules merged in cell by cell (start_rolling), the stored rows serving
    meanwhile; nothing stored yet: nothing to merge; a set-up cut short ("preparing") goes on
    where it stopped; a queue lost while work waited in it is made again from the data."""
    waiting = False
    while not _stop:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_try_advisory_lock(hashtextextended('h3rules', 0))")
            got = cur.fetchone()[0]
        conn.commit()
        if got:
            break
        if not waiting:
            log.info("another instance is setting up the statistics rules — waiting")
            waiting = True
        time.sleep(5)
    else:
        return
    try:
        version, state = rules_state(conn)
        if version != RULES_VERSION or state == "preparing":
            if stats_empty(conn) and state != "preparing":
                set_rules(conn, "done")
            else:
                start_rolling(conn, get_device_ids(conn), resume=state == "preparing")
        elif not queue_existed:
            with conn.cursor() as cur:
                cur.execute("SELECT km_h3_todo_refill(%s)", (state == "rolling",))
                refilled = cur.fetchone()[0]
            conn.commit()
            if refilled:
                log.warning(
                    f"cell queue was missing: {refilled} entries queued again from the data"
                )
    finally:
        conn.rollback()  # an error above left the transaction aborted
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_unlock(hashtextextended('h3rules', 0))")
        conn.commit()


# km_h3_prep row that marks km_h3_rolling_start as done in the current set-up
_PREP_START = ("", -1)


def start_rolling(conn, devices: list, resume: bool = False):
    """Merge new rules in without emptying the statistics: every device's cursor goes to its
    newest bead, its hour rows are made again with the new rules, and every cell holding
    statistics or touched by a device is queued; the queue then replaces cell by cell what
    the old rules made, the ingest going on meanwhile. Marked "preparing" until set up, so no
    instance ingests before (they wait on the session lock). Each step commits together with
    its mark in km_h3_prep, so a set-up cut short goes on where it stopped (resume) instead
    of starting again: the start step is never run twice in one set-up, since moving the
    cursors again would skip the beads that came in between."""
    started = time.time()
    done: set = set()
    if resume:
        with conn.cursor() as cur:
            cur.execute("SELECT server_id, device_id FROM km_h3_prep")
            done = {(str(s), int(d)) for s, d in cur.fetchall()}
        conn.commit()
    cells = 0
    if _PREP_START not in done:
        set_rules(conn, "preparing")
        with conn.cursor() as cur:
            cur.execute("DELETE FROM km_h3_prep")
            cur.execute("SELECT km_h3_rolling_start()")
            cells = cur.fetchone()[0]
            cur.execute("INSERT INTO km_h3_prep VALUES (%s, %s)", _PREP_START)
        conn.commit()
    elif done:
        log.warning(f"rules {RULES_VERSION}: set-up resumed, {len(done) - 1} device(s) done")
    for server_id, dev in devices:
        if (server_id, dev) in done:
            continue
        with conn.cursor() as cur:
            cur.execute("SELECT km_h3_rolling_device(%s, %s)", (server_id, dev))
            cells += cur.fetchone()[0]
            cur.execute("INSERT INTO km_h3_prep VALUES (%s, %s)", (server_id, dev))
        conn.commit()
        if _stop:
            return
    set_rules(conn, "rolling")
    with conn.cursor() as cur:
        cur.execute("DELETE FROM km_h3_prep")
    conn.commit()
    log.warning(
        f"rules {RULES_VERSION}: merging in, {cells} cells queued, "
        f"prepared in {time.time() - started:.0f}s; the stored statistics serve meanwhile"
    )


def finish_rolling(conn):
    """A rules merge whose queue is empty is done."""
    version, state = rules_state(conn)
    if version != RULES_VERSION or state != "rolling":
        return
    with conn.cursor() as cur:
        cur.execute("SELECT NOT EXISTS (SELECT 1 FROM km_h3_todo)")
        empty = cur.fetchone()[0]
    conn.commit()
    if empty:
        set_rules(conn, "done")
        log.warning(f"rules {RULES_VERSION}: merged in, every cell remade")


def run_rebuild(conn, job_id):
    """Execute the rebuild: truncate ALL derived h3 tables + delete the h3 cursors in
    ONE transaction (never one without the other — a cursor reset with aggregates kept
    double-counts; a truncate with cursors kept under-counts), and record the rules
    version the new rows will be made with. The re-ingest is NOT part of the job: the
    live scheduler rebuilds from km_pruned chunk by chunk (visible as h3 pending on the
    status page). TRUNCATE waits for any in-flight chunk tx (ACCESS EXCLUSIVE), so an
    overlapping chunk commits first and is then wiped — consistent either way."""
    with conn.cursor() as cur:
        cur.execute(f"TRUNCATE {DERIVED_TABLES}")
        cur.execute("DELETE FROM system_cursors WHERE worker_name = %s", (WORKER_NAME,))
        cur.execute(f"COMMENT ON TABLE km_h3_agg IS 'rules {RULES_VERSION}'")
    conn.commit()
    finish_job(conn, job_id, "succeeded", {"note": "derived state wiped; live loop re-ingests"})
    log.warning(f"{REBUILD_JOB_KIND} #{job_id}: derived tables + cursors wiped — re-ingest starts")


def reconcile_dropped(conn, cursors: dict, desired: set, mode: str):
    """Take (server,device) pairs that left the desired h3 set out of the statistics. This
    is the single choke point every exit funnels through (h3 toggle off, device disabled,
    device deleted — all shrink the desired set).
    - both modes: km_h3_drop takes the pair's cursor and queues the cells it touched (its
      hour rows); the queue remakes them from the devices still in the set, so its residue
      in the device-blind tables goes cell by cell while the statistics keep serving.
    - heavy additionally deletes the pair's km_h3_stats rows now (surgical, instant).
    Returns the purged pairs (caller prunes its in-memory cursor map)."""
    stale = set(cursors) - desired
    for server_id, dev in stale:
        with conn.cursor() as cur:
            if mode == "heavy":
                cur.execute(
                    "DELETE FROM km_h3_stats WHERE server_id = %s AND device_id = %s",
                    (server_id, dev),
                )
            cur.execute("SELECT km_h3_drop(%s, %s)", (server_id, dev))
            row = cur.fetchone()
        conn.commit()
        log.warning(
            f"server={server_id} dev={dev} left the h3 set (mode={mode}) — "
            f"{row[0] if row else 0} cells queued to remake without it"
            + (", fine head deleted" if mode == "heavy" else "")
        )
    return stale


# ── Changed hours: find and recompute ─────────────────────────────────────────


class ChangeCheck:
    """Which devices' hours to check for changes, and the changed hours still to recompute.
    In memory only: after a restart every device is checked again from scratch, which finds
    whatever was left (the fingerprint, not this object, is the record)."""

    def __init__(self):
        self.checked_recent: dict = {}  # key -> time.monotonic() of the last recent check
        self.checked_all: dict = {}  # key -> time.monotonic() of the last full check
        self.pending: dict = {}  # key -> [hour, ...] still to recompute

    def due(self, key, now):
        """None (no check due), "all" or "recent"."""
        if now - self.checked_all.get(key, float("-inf")) >= CHECK_ALL_S:
            return "all"
        if now - self.checked_recent.get(key, float("-inf")) >= CHECK_RECENT_S:
            return "recent"
        return None

    def forget(self, keys):
        for key in keys:
            self.checked_recent.pop(key, None)
            self.checked_all.pop(key, None)
            self.pending.pop(key, None)


def changed_hours(conn, server_id, device_id, since):
    """The hours whose beads no longer match what the statistics took in (since None: all)."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT hour FROM km_device_hours_changed(%s, %s, %s)", (server_id, device_id, since)
        )
        hours = [r[0] for r in cur.fetchall()]
    conn.commit()
    return hours


def check_changes(conn, check: ChangeCheck, devices: list, deadline: float):
    """Find changed hours of the devices due for a check and queue their cells (the queue
    workers remake them): per hour of the day, or for every hour when there are more than
    CHANGED_QUEUE (each cell then once for all). Until the deadline; the rest next pass.
    Returns the hours queued."""
    now = time.monotonic()
    for key in devices:
        kind = check.due(key, now)
        if kind is None:
            continue
        since = (
            None
            if kind == "all"
            else datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=CHECK_RECENT_DAYS)
        )
        hours = changed_hours(conn, key[0], key[1], since)
        check.checked_recent[key] = now
        if kind == "all":
            check.checked_all[key] = now
        if hours:
            check.pending[key] = sorted(
                set(check.pending.get(key, [])) | set(hours), key=lambda h: (h.hour, h)
            )
    all_hours = sum(len(v) for v in check.pending.values()) > CHANGED_QUEUE
    done = 0
    for key in list(check.pending):
        while check.pending.get(key) and time.monotonic() < deadline and not _stop:
            batch = check.pending[key][:QUEUE_HOURS_PER_CALL]
            t0 = time.perf_counter()
            entries = _chunk_call(
                conn,
                "SELECT km_h3_queue_changed(%s, %s, %s::timestamp[], %s)",
                (key[0], key[1], batch, all_hours),
                key[0],
                key[1],
                "changed",
            )[0]
            check.pending[key] = check.pending[key][len(batch) :]
            done += len(batch)
            log.info(
                f"server={key[0]} dev={key[1]} changed | {len(batch)} hour(s) from "
                f"{batch[0]:%Y-%m-%d %H}h | {entries} cells queued"
                f"{' for every hour' if all_hours else ''} | "
                f"{(time.perf_counter() - t0) * 1000:.0f}ms"
            )
        if not check.pending.get(key):
            check.pending.pop(key, None)
    return done


# ── Per-device chunk tasks (thread pool) ──────────────────────────────────────

_tl = threading.local()  # each worker thread owns one connection
_worker_conns: list = []  # every worker connection, for closing at exit
_worker_conns_lock = threading.Lock()

_RETRYABLE = (psycopg2.errors.DeadlockDetected, psycopg2.errors.SerializationFailure)


def _worker_conn():
    """This thread's connection (lazy; reconnects if closed). None only when stopping."""
    conn = getattr(_tl, "conn", None)
    if conn is None or conn.closed:
        conn = connect_with_retry()
        _tl.conn = conn
        if conn is not None:
            with _worker_conns_lock:
                _worker_conns.append(conn)
    return conn


def _close_worker_conns():
    with _worker_conns_lock:
        for c in _worker_conns:
            try:
                c.close()
            except Exception:
                pass
        _worker_conns.clear()


def _chunk_call(conn, sql, params, server_id, device_id, what):
    """Run one chunk function + commit; retry deadlock/serialization failures (the shared
    agg tables are upserted by every device) with a short random backoff."""
    for attempt in range(1, DEADLOCK_RETRIES + 1):
        try:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                row = cur.fetchone()
            conn.commit()
            return row
        except _RETRYABLE as e:
            conn.rollback()
            if attempt == DEADLOCK_RETRIES:
                raise
            log.warning(
                f"server={server_id} dev={device_id} {what} {type(e).__name__} — "
                f"retry {attempt}/{DEADLOCK_RETRIES - 1}"
            )
            time.sleep(random.uniform(0.05, 0.3))


def device_task(server_id, device_id, mode):
    """One device's chunk + commit. Returns a result dict; never raises on DB errors
    (ok=False), never touches shared state."""
    res = {"key": (server_id, device_id), "ok": True, "skipped": False}
    if _stop:
        res["skipped"] = True
        return res
    conn = _worker_conn()
    if conn is None:
        res["skipped"] = True
        return res
    try:
        t0 = time.perf_counter()
        res["groups"], res["new_cursor"], res["beads"] = _chunk_call(
            conn,
            "SELECT groups_upserted, new_cursor, beads FROM km_h3_ingest_chunk(%s, %s, %s, %s, true)",
            (server_id, device_id, CHUNK_SIZE, mode),
            server_id,
            device_id,
            "h3",
        )
        res["elapsed"] = time.perf_counter() - t0
    except psycopg2.Error as e:
        log.error(f"server={server_id} dev={device_id} DB error: {e!r}")
        try:
            conn.rollback()
        except Exception:
            pass
        if conn.closed:
            _tl.conn = None  # reconnect lazily on this thread's next task
        res["ok"] = False
    return res


def queue_task(mode):
    """One batch of the cell queue (km_h3_todo_step) + commit on this worker's connection.
    Returns a result dict like device_task: cells remade and their weight (0: nothing to
    claim). The weight is what the batch stands for — the data stored under the cells — which
    is what a step's cost follows, not the number of entries."""
    res = {"key": None, "ok": True, "skipped": False, "cells": 0, "weight": 0}
    conn = None if _stop else _worker_conn()
    if conn is None:
        res["skipped"] = True
        return res
    try:
        t0 = time.perf_counter()
        res["cells"], res["weight"] = _chunk_call(
            conn,
            "SELECT remade, weight FROM km_h3_todo_step(%s, %s)",
            (TODO_BATCH, mode),
            "-",
            "-",
            "queue",
        )
        res["elapsed"] = time.perf_counter() - t0
    except psycopg2.Error as e:
        log.error(f"queue DB error: {e!r}")
        try:
            conn.rollback()
        except Exception:
            pass
        if conn.closed:
            _tl.conn = None
        res["ok"] = False
    return res


def fill_task():
    """One step of the first fill of km_h3_agg_by_hour + commit; regions 0 once it is filled."""
    res = {"key": None, "ok": True, "skipped": False, "regions": 0}
    conn = None if _stop else _worker_conn()
    if conn is None:
        res["skipped"] = True
        return res
    try:
        t0 = time.perf_counter()
        (res["regions"],) = _chunk_call(
            conn, "SELECT km_h3_by_hour_fill_step()", (), "-", "-", "fill"
        )
        res["elapsed"] = time.perf_counter() - t0
    except psycopg2.Error as e:
        log.error(f"hour rollup fill DB error: {e!r}")
        try:
            conn.rollback()
        except Exception:
            pass
        if conn.closed:
            _tl.conn = None
        res["ok"] = False
    return res


# ── Main loop ─────────────────────────────────────────────────────────────────


def main():
    log.info(
        f"Ingestor v2 starting | CHUNK={CHUNK_SIZE} WORKERS={WORKERS} engine=line-hex source=km_pruned"
    )

    conn = connect_with_retry()
    if conn is None:
        return
    if not wait_for_source_tables(conn):
        conn.close()
        return
    # The cell queue is derived: if it is missing (a restore, a dropped table), it is made
    # again from the data below, once the schema has created it empty.
    queue_existed = table_exists(conn, "km_h3_todo")
    apply_schema(conn)

    # Before ingesting anything: if the rollups no longer agree with the fine table,
    # rebuild them. Ingesting on top of a stale base is what makes the divergence
    # permanent, so this has to happen before the first chunk, not after.
    reconcile_prerolls(conn)
    reconcile_by_hour(conn)

    # Before the first chunk: a rules change is set up to merge in (one instance), a lost
    # queue is made again.
    prepare_rules(conn, queue_existed)

    cursors = get_cursors(conn)
    log.info(f"Resuming {len(cursors)} per-(server,device) cursor(s)")

    pool = ThreadPoolExecutor(max_workers=WORKERS + QUEUE_WORKERS, thread_name_prefix="h3w")
    chunks_done = 0
    rows_seen = 0
    last_devscan = 0.0
    last_maint = float("-inf")
    devices: list = []
    check = ChangeCheck()
    current_mode = None  # the mode the stored statistics are built with, read at the first scan
    setting = None  # fuposta.h3_mode as last read

    # Continuous scheduling, no per-pass barrier (a barrier idled workers on the slowest
    # chunk and on late passes with fewer devices than workers). At most one in-flight
    # task per device; a finished device is resubmitted at the back of the executor's FIFO
    # queue, so a big backfill can't starve the others' live edge. Each worker has its own
    # connection and commits its own chunk + cursor advance inside the SQL function. Only
    # this thread mutates cursors/counters/due.
    inflight: dict = {}  # future -> (server_id, device_id)
    started: dict = {}  # future -> time.monotonic() at submit, for the Workers row
    due: dict = {}  # key -> time.monotonic() when it may be submitted again (absent = now)

    def handle(fut):
        """Fold one finished task into cursors/counters and set the device's next due time."""
        nonlocal chunks_done, rows_seen
        key = inflight.pop(fut)
        started.pop(fut, None)
        r = fut.result()
        did_work = False
        if key == FILL_KEY:
            if not r["skipped"] and r["ok"] and r["regions"]:
                did_work = True
                log.info(f"fill | {r['regions']} regions | {r['elapsed'] * 1000:.0f}ms")
        elif key in QUEUE_KEYS:
            if not r["skipped"] and r["ok"] and r["cells"]:
                did_work = True
                log.info(
                    f"queue | {r['cells']} cells remade | {r['weight']} weight "
                    f"| {r['elapsed'] * 1000:.0f}ms"
                )
        elif not r["skipped"] and r["ok"]:
            server_id, device_id = r["key"]
            groups, new_cursor, beads = r["groups"], r["new_cursor"], r["beads"]
            prev = cursors.get(r["key"], 0)
            cursors[r["key"]] = int(new_cursor or 0)
            if beads:
                did_work = True
                chunks_done += 1
                rows_seen += int(beads)
                log.info(
                    f"server={server_id} dev={device_id} chunk={chunks_done:4d} | "
                    f"groups={groups:6d} | beads={beads} | last id {prev}..{new_cursor} "
                    f"| {r['elapsed'] * 1000:.0f}ms | mode={current_mode}"
                )
        # Caught up, DB error or skipped: back off SLEEP_S for this device only.
        due[key] = time.monotonic() + (0.0 if did_work else SLEEP_S)

    def drain(only=None):
        """Wait for in-flight tasks (all, or those whose key is in `only`) and fold them in."""
        for fut in [f for f, k in inflight.items() if only is None or k in only]:
            handle(fut)

    while not _stop:
        try:
            if time.time() - last_devscan > DEVSCAN_S:
                if current_mode is None:
                    current_mode = load_mode(conn)
                devices = get_device_ids(conn)
                desired = set(devices)
                # A dropped device's in-flight chunk would re-create the cursor/rows being purged.
                stale = (set(cursors) | set(inflight.values())) - desired
                drain(stale)
                for key in stale:
                    due.pop(key, None)
                for key in reconcile_dropped(conn, cursors, desired, current_mode):
                    cursors.pop(key, None)
                check.forget(stale)
                wanted = snapshot_settings(conn)["h3_mode"]
                if wanted != setting and wanted not in MODES:
                    log.warning(f"fuposta.h3_mode {wanted!r} is unknown: staying {current_mode}")
                setting = wanted
                if wanted in MODES and wanted != current_mode:
                    drain()
                    do_mode_switch(conn, current_mode, wanted)
                    current_mode = wanted
                    cursors = get_cursors(conn)  # switch may have cleared them
                    due.clear()
                last_devscan = time.time()

            # Heartbeat tick is 60 s (alive < 180 s), so SLEEP_S granularity is plenty.
            if time.monotonic() - last_maint >= SLEEP_S:
                # fuposta.rebuild consumer: wipe derived state; the scheduler below
                # re-ingests from km_pruned. Drain first: it truncates and deletes cursors.
                job_id = claim_rebuild_job(conn)
                if job_id is not None:
                    drain()
                    run_rebuild(conn, job_id)
                    cursors = {}
                    due.clear()
                    check = ChangeCheck()
                # Changed hours go to the cell queue (the queue workers remake them); a rules
                # merge whose queue is empty is done.
                check_changes(conn, check, devices, time.monotonic() + RECOMPUTE_BUDGET_S)
                finish_rolling(conn)
                now_m = time.monotonic()
                heartbeat(
                    conn,
                    len(devices),
                    current_mode,
                    {
                        "busy": len(started),
                        "slots": WORKERS + QUEUE_WORKERS,
                        "oldest_s": round(max((now_m - t for t in started.values()), default=0)),
                        "stall_s": STALL_S,
                    },
                )
                last_maint = time.monotonic()

            now = time.monotonic()
            busy = set(inflight.values())
            for key in devices + QUEUE_KEYS + [FILL_KEY]:
                if key not in busy and due.get(key, 0.0) <= now:
                    if key == FILL_KEY:
                        fut = pool.submit(fill_task)
                    elif key in QUEUE_KEYS:
                        fut = pool.submit(queue_task, current_mode)
                    else:
                        fut = pool.submit(device_task, key[0], key[1], current_mode)
                    inflight[fut] = key
                    started[fut] = time.monotonic()

            if inflight:
                done, _ = wait(list(inflight), timeout=1.0, return_when=FIRST_COMPLETED)
                for fut in done:
                    handle(fut)
            else:
                # Nothing running, nothing due: sleep to the earliest due time (<=1 s steps).
                nxt = min(
                    (due.get(k, 0.0) for k in devices + QUEUE_KEYS + [FILL_KEY]),
                    default=now + SLEEP_S,
                )
                time.sleep(min(1.0, max(nxt - now, 0.0)))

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

    pool.shutdown(wait=True)
    drain()  # count chunks that finished while stopping
    _close_worker_conns()
    log.info(f"Stopped cleanly (chunks={chunks_done}, ~rows={rows_seen})")
    if conn is not None:
        conn.close()


def schema_only():
    """`ingestor.py --schema-only`: connect, apply the idempotent schema, exit.
    start.sh runs this BEFORE gunicorn so the HTTP API never serves against a
    fresh volume whose km_h3_* tables don't exist yet (the ingestor proper
    applies the same schema again — harmless)."""
    conn = connect_with_retry()
    if conn is None or not wait_for_source_tables(conn):
        sys.exit(1)
    apply_schema(conn)
    conn.close()


if __name__ == "__main__":
    if "--schema-only" in sys.argv[1:]:
        schema_only()
    else:
        main()
