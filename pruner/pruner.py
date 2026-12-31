#!/usr/bin/env python3
"""
kalamaps_pruner — continuous pruner service.

Blueprint: future_position_stats/ingestor.py (cursor resume, chunked, sleep-on-
empty, SIGTERM-graceful, DB-error recovery). Algorithm: pruner_core (the
robust two-state machine + nested LOD dither chain).

Reads clean positions (is_spike=false) from the loader's km_positions in
kalamaps_db — one DB, one connection — and writes the pruned visual archive
km_pruned (d_log2 / t_log2), keyed (server_id, deviceid, id). Resumable per
(server, device) via km_pruner_state. The loader despikes upstream, so the pruner
runs only the robust two-state machine + LOD chains.

Determinism model (v1): each run reprocesses a band with backward LOOKBACK
context and forward context up to now, but COMMITS only points older than the
300 s decision horizon (the tail recomputes next run with full forward context),
delete-and-replacing the committed band so there are never orphan rows. Strict
batch==incremental + O(new) via persisted machine/anchor state is the documented
next increment.

Control plane (kalamaps_db): heartbeat km_workers, claim km_jobs
(pruner.run / pruner.backfill), snapshot km_settings(pruner.*)
+ km_tiers once per run.

Env:
    POSTGRES_HOST / PORT / USER / PASSWORD
    KM_DB                  db holding both km_positions and km_pruned (default kalamaps_db)
    KM_PRUNER_SOURCE_TABLE source table (default km_positions)
    KM_PRUNER_SOURCE_KNOTS '1' = source speed is knots, convert ×1.852 (default 1)
    KM_PRUNER_LOOKBACK_S   backward context window (default 21600 = 6 h)
    KM_PRUNER_LOOKBACK_ROWS clean rows of that window a band reads at most (default 21600 =
                           6 h at 1 fix/s); reaches back further to the bead it continues from
    KM_PRUNER_BAND_ROWS    clean rows a band commits at most (default 100000); it ends before
                           BACKFILL_DAYS are over where a fast device fills that
    KM_PRUNER_IDLE_S       despiked-front static this long = stream ended, commit its tail (default 900)
    KM_PRUNER_INITIAL_S    first-touch incremental window (default 86400 = 1 d)
    KM_PRUNER_BACKFILL_DAYS backfill chunk size in days (default 14)
    PRUNER_TICK_S          fallback loop tick when km_settings absent (default 60)
    KM_PRUNER_WORKERS      incremental/backfill pool size (default cpu-2)
    KM_PRUNER_TICK_DRAIN_S bound of one incremental pump pass (default 20)
    KM_PRUNER_BUSY_SLEEP_S re-tick sleep while catching up (default 1)
    KM_PRUNER_SLICE_STALL_S evict an in-flight slice after this long (default 1800)
"""

import json
import logging
import multiprocessing as mp
import os
import re
import signal
import threading
import time
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg2
import psycopg2.extras
from pruner_core import Kept, Point, RobustConfig, assign_levels, prune
from value_notes import band_notes, encode, sample

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("pruner")

WORKER_NAME = "pruner"
VERSION = "0.1.0"

PGHOST = os.environ.get("POSTGRES_HOST", "kalamaps_postgis")
PGPORT = int(os.environ.get("POSTGRES_PORT", "5432"))
PGUSER = os.environ.get("POSTGRES_USER", "kalamaps_user")
PGPASS = os.environ.get("POSTGRES_PASSWORD", "change_me_db_password")

KM_DB = os.environ.get("KM_DB", "kalamaps_db")
# Source is the loader's km_positions, in KM_DB (one connection — no separate
# source DB). Only clean rows (is_spike=false) are read; the loader despikes
# upstream. Rows are keyed (server_id, deviceid, id) and copied verbatim.
SRC_TABLE = os.environ.get("KM_PRUNER_SOURCE_TABLE", "km_positions")
SRC_KNOTS = os.environ.get("KM_PRUNER_SOURCE_KNOTS", "1") == "1"

HORIZON_S = 300.0
# The commit ceiling holds back HORIZON_S of DATA beyond the band edge (not just
# wall clock): is_spike is NULL until despiked, so past `despiked` the machine sees
# nothing, and a band cut there mid-onset drops the whole pending acceleration as
# a 1-2 point stub (100 clean rows -> 2 kept). IDLE_S is the
# escape hatch: despiked static this long = the stream ended, its tail is final.
IDLE_S = float(os.environ.get("KM_PRUNER_IDLE_S", 900))
FIXTIME_RES_S = 1e-6  # fixtime resolution (timestamp, microseconds)
LOOKBACK_S = float(os.environ.get("KM_PRUNER_LOOKBACK_S", 21600))
# Second bound on the backward context: without it the rows read per band grow with the fix
# rate (10 fix/s: ten times the rows of 1 fix/s for the same new data). See _context_start.
LOOKBACK_ROWS = max(1, int(os.environ.get("KM_PRUNER_LOOKBACK_ROWS", 21600)))
INITIAL_S = float(os.environ.get("KM_PRUNER_INITIAL_S", 86400))
BACKFILL_DAYS = float(os.environ.get("KM_PRUNER_BACKFILL_DAYS", 14))
# Second bound on a band: its rows are all held in memory at once, so bounded by time alone it
# grows with the fix rate. See _band_end and _band_start.
BAND_ROWS = max(1, int(os.environ.get("KM_PRUNER_BAND_ROWS", 100000)))
# verify_archive repairs for at most this long per device per slice, so a big device's
# catch-up spreads over slices.
GAP_DRAIN_S = float(os.environ.get("KM_PRUNER_GAP_DRAIN_S", 20))
# verify_archive walks each device's archive in windows of this many days, oldest first,
# and starts the next full pass this long after one ended. The newest window, where late
# uploads land, it checks every VERIFY_RECENT_S. Measured on the largest devices:
# about 1 s per 14-day window.
VERIFY_WINDOW_DAYS = float(os.environ.get("KM_PRUNER_VERIFY_WINDOW_DAYS", 14))
VERIFY_EVERY_S = float(os.environ.get("KM_PRUNER_VERIFY_EVERY_S", 86400))
VERIFY_RECENT_S = float(os.environ.get("KM_PRUNER_VERIFY_RECENT_S", 600))
DEFAULT_TICK_S = float(os.environ.get("PRUNER_TICK_S", 60))
HEALTH_PORT = int(os.environ.get("PRUNER_API_PORT", "5002"))
# /health returns 503 once the loop hasn't beaten in this long. The in-job
# progress points bump it, so a long catch-up sweep keeps /health green instead of
# flapping to unhealthy. Observability only: compose does not restart on unhealthy,
# so this never triggers a restart.
HEALTH_STALE_S = float(os.environ.get("PRUNER_HEALTH_STALE_S", max(180.0, 3 * DEFAULT_TICK_S)))
# DB-down is not a crash: retry the connection in-process with backoff (cap
# RECONNECT_MAX_S) so a postgis bounce doesn't fast-cycle the container.
RECONNECT_BASE_S = float(os.environ.get("PRUNER_RECONNECT_BASE_S", 5))
RECONNECT_MAX_S = float(os.environ.get("PRUNER_RECONNECT_MAX_S", 30))
# devices are independent → a backfill fans out one process per device.
# Default leaves 2 cores for Postgres + the rest of the stack.
PARALLELISM = int(os.environ.get("KM_PRUNER_WORKERS", "0")) or max(1, (os.cpu_count() or 2) - 2)
# Bounds ONE pump pass of run_incremental_slice so the main loop keeps its
# heartbeat/settings/job cadence; in-flight slices persist across passes.
TICK_DRAIN_S = float(os.environ.get("KM_PRUNER_TICK_DRAIN_S", 20.0))
# While the pump is behind (slices in flight or queued), re-pump promptly
# instead of sleeping the full tick — the loader's BACKFILL_BUSY_SLEEP_S pattern.
BUSY_SLEEP_S = float(os.environ.get("KM_PRUNER_BUSY_SLEEP_S", 1.0))
# mp.Pool loses a task silently if its worker dies mid-slice (OOM kill): the AsyncResult
# never completes, the unit would sit in _in_flight forever (never re-dispatched, jobs
# blocked in the drain). Evict after this long; the next tick re-queues the unit. Generous:
# a slice is one bounded front band + GAP_DRAIN_S of gap bands, but a dense band can run
# minutes — and a wrongly evicted STILL-RUNNING slice re-dispatched means two prune_bands
# racing the same band.
SLICE_STALL_S = float(os.environ.get("KM_PRUNER_SLICE_STALL_S", 1800))

SCHEMA_FILE = os.path.join(os.path.dirname(__file__), "schema.sql")
MIGRATIONS_FILE = os.path.join(os.path.dirname(__file__), "migrations.sql")
SPEED_FACTOR = 1.852 if SRC_KNOTS else 1.0

# (log2_m, distance_m, time_min, min_zoom). Keyed by the threshold's exponent so
# a tier can be added without renumbering the others — docs/design/lod-tier-ladder.md.
# One tier per zoom z4..z12, each sized at ~3.4 screen px on 512 px tiles.
TIER_SEED = [
    (15, 32768, 8192, 0),
    (14, 16384, 4096, 4),
    (13, 8192, 2048, 5),
    (12, 4096, 1024, 6),
    (11, 2048, 512, 7),
    (10, 1024, 512, 8),
    (9, 512, 256, 9),
    (8, 256, 128, 10),
    (7, 128, 64, 11),
    (6, 64, 64, 12),
    (5, 32, 64, 14),
    (4, 16, 64, 18),
    (3, 8, 64, 19),
]

_stop = False
_last_tick = time.time()  # in-memory liveness for /health; bumped each loop + per unit of work


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — stopping after current unit of work")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def _worker_init():
    """Pool workers must NOT inherit the graceful handlers: spawn re-imports this
    module, which re-runs the signal.signal() registrations above, so a worker
    would catch SIGTERM (set _stop, keep running) and pool.terminate() would hang
    forever in join — the exact deadlock that wedged the live loader. Reset to
    defaults so terminate() actually kills workers."""
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)


# ── persistent incremental pool ──────────────────────────────────────────────
# One spawn pool reused across ticks — the spawn re-import cost is paid once, not
# per tick. _in_flight: (server_id, device) -> (AsyncResult, dispatched_monotonic);
# slices may span ticks, that is the point (no tick barrier). maxtasksperchild bounds
# worker RSS growth over a 24/7 run.
_pool = None
_in_flight = {}
_evicted = {}  # (server_id, device) -> (AsyncResult, evicted_monotonic) — see _reap_evicted
_last_served = {}  # (server_id, device) -> last dispatch monotonic (cross-pass rotation)


def _busy():
    """Busy slots for the heartbeat: how many units run, of how many slots, the oldest's age
    and the limit after which it counts as stalled (the panel's "Workers" row). An evicted
    unit still holds its slot; its age counts from its dispatch."""
    now = time.monotonic()
    ages = [now - t0 for _, t0 in _in_flight.values()]
    ages += [now - t0 + SLICE_STALL_S for _, t0 in _evicted.values()]
    return {
        "busy": len(ages),
        "slots": PARALLELISM,
        "oldest_s": round(max(ages, default=0)),
        "stall_s": SLICE_STALL_S,
    }


def _reap_evicted():
    """Tombstones for stall-evicted slices. Eviction frees the dispatch slot, it does NOT
    stop the worker — re-dispatching the device would race two prune_bands on the same
    band (PK abort / DELETE deadlock), and a job's wipe could race a zombie's late commit.
    The unit stays blocked (dispatch scan skips it, slot accounting counts it) until the
    AsyncResult lands (result discarded — its bands are committed) or a second
    SLICE_STALL_S passes (worker presumed dead: the lost-task case eviction exists for)."""
    now_mono = time.monotonic()
    for u, (r, t0) in list(_evicted.items()):
        if r.ready():
            del _evicted[u]
        elif now_mono - t0 > SLICE_STALL_S:
            log.error(f"{u[0]}/{u[1]}: evicted slice never returned — presumed lost, unblocking")
            del _evicted[u]


def _get_pool():
    global _pool
    if _pool is None:
        _pool = mp.get_context("spawn").Pool(
            PARALLELISM, initializer=_worker_init, maxtasksperchild=64
        )
    return _pool


def _shutdown_pool(grace_s=8.0):
    """Give in-flight slices a grace window (each self-bounds via GAP_DRAIN_S),
    then terminate. Safe only because _worker_init restored SIG_DFL in workers —
    otherwise terminate()'s SIGTERM is swallowed and join() hangs."""
    global _pool, _in_flight
    if _pool is not None:
        deadline = time.monotonic() + grace_s
        while _in_flight and time.monotonic() < deadline:
            _in_flight = {u: (r, t0) for u, (r, t0) in _in_flight.items() if not r.ready()}
            if _in_flight:
                time.sleep(0.1)
        _pool.terminate()
        _pool.join()
    _pool = None
    _in_flight = {}
    _evicted.clear()


# ── in-process /health (readiness; the loop is PID 1 so a crash exits the
# container and Docker restart: unless-stopped brings it back) ─────────────────
def _tick():
    global _last_tick
    _last_tick = time.time()
    return _last_tick


class _HealthHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path.rstrip("/") not in ("", "/health"):
            self.send_response(404)
            self.end_headers()
            return
        age = time.time() - _last_tick
        ok = age < HEALTH_STALE_S
        self.send_response(200 if ok else 503)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(
            json.dumps({"status": "ok" if ok else "stale", "loop_age_s": round(age, 1)}).encode()
        )

    def log_message(self, *_a):  # silence per-request logging
        pass


def start_health_server():
    srv = HTTPServer(("0.0.0.0", HEALTH_PORT), _HealthHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log.info(f"/health on :{HEALTH_PORT} (stale > {HEALTH_STALE_S:.0f}s)")


def connect(timeout=None):
    # A wait for a lock ends in an error the loop recovers from, instead of a silent hang;
    # a transaction left open by mistake is ended instead of holding its locks.
    # timeout: seconds to give up connecting (None: libpq's default, no limit).
    c = psycopg2.connect(
        host=PGHOST,
        port=PGPORT,
        user=PGUSER,
        password=PGPASS,
        dbname=KM_DB,
        connect_timeout=timeout,
        options="-c lock_timeout=120s -c idle_in_transaction_session_timeout=600s",
    )
    # naive-UTC convention (matches the loader): pin the session tz so
    # EXTRACT(EPOCH FROM fixtime)/to_timestamp() agree with the stored naive-UTC values.
    with c.cursor() as cur:
        cur.execute("SET TIME ZONE 'UTC'")
    c.commit()
    return c


def _sleep_interruptible(secs):
    """Sleep up to secs, waking early on _stop so shutdown stays responsive."""
    for _ in range(int(secs)):
        if _stop:
            return
        time.sleep(1)


def connect_with_retry():
    """connect(), but a down DB is not fatal: retry in-process with backoff
    (capped at RECONNECT_MAX_S) instead of exiting and letting Docker fast-cycle
    the container. A non-DB crash still propagates and restarts the container."""
    delay = RECONNECT_BASE_S
    while not _stop:
        try:
            return connect()
        except psycopg2.Error as e:
            log.error(f"DB unreachable ({e!r}) — retrying in {delay:.0f}s")
            _sleep_interruptible(delay)
            delay = min(delay * 2, RECONNECT_MAX_S)
    return None


# ── bootstrap ────────────────────────────────────────────────────────────────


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


def _vacuum_unset(km):
    """Whether km_pruned lacks the insert-vacuum setting; None without the table."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT NOT coalesce(reloptions::text LIKE '%autovacuum_vacuum_insert%', false) "
            "FROM pg_class WHERE oid = to_regclass('km_pruned')"
        )
        row = cur.fetchone()
    km.commit()
    return row and row[0]


def _first_vacuum(km):
    """Mark the pages of a converted database all-visible, so that its tiles read the index
    alone from this start on. Autovacuum does it later where this one fails."""
    log.info("Vacuuming km_pruned")
    km.autocommit = True
    try:
        with km.cursor() as cur:
            cur.execute("VACUUM km_pruned")
    except psycopg2.Error as e:
        log.warning(f"VACUUM km_pruned left to autovacuum: {e}")
    finally:
        km.autocommit = False


# Indexes of km_pruned that steps 4 and 5 of migrations.sql have built replacements for.
REPLACED_INDEXES = [
    "km_pruned_d_idx",
    "km_pruned_t_idx",
    "km_pruned_d7_idx",
    *(f"km_pruned_geom_d{n}" for n in range(6, 16)),
    *(f"km_pruned_geom_d{n}_c" for n in (6, 7, 8, 10, 12)),
]


def _replaced_present(km):
    with km.cursor() as cur:
        cur.execute(
            "SELECT n FROM unnest(%s) AS n WHERE to_regclass(n) IS NOT NULL", (REPLACED_INDEXES,)
        )
        names = [r[0] for r in cur.fetchall()]
    km.commit()
    return names


def _drop_replaced(names):
    """Drop them CONCURRENTLY, on a connection of its own: it waits for the transactions that
    hold km_pruned while readers and writers go on. A plain DROP queues every later reader
    behind that wait. One that fails stays, maybe marked invalid, until the next start."""
    log.info(f"Dropping replaced indexes of km_pruned: {', '.join(names)}")
    km = None
    try:
        km = connect()
        km.autocommit = True
        with km.cursor() as cur:
            cur.execute("SET lock_timeout = 0")
            # A pruner that is killed leaves no backend behind, waiting with the table's
            # lock in the way of the next start's schema.
            cur.execute("SET client_connection_check_interval = '10s'")
            for name in names:
                # migrations-lint: allow (CONCURRENTLY cannot run in the migration's transaction)
                cur.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
        log.info("Replaced indexes of km_pruned dropped")
    except psycopg2.Error as e:
        log.warning(f"Replaced indexes of km_pruned left for the next start: {e}")
    finally:
        if km is not None:
            km.close()


def bootstrap(km):
    """Migrations first (an older database to the current shape), then the schema, in one
    transaction under one lock timeout. Returns the thread that drops replaced indexes,
    None when there are none."""
    texts = []
    for path in (MIGRATIONS_FILE, SCHEMA_FILE):
        with open(path) as f:
            texts.append(f.read())
    unset = _vacuum_unset(km)
    _apply_sql(km, texts)
    if unset and _vacuum_unset(km) is False:
        _first_vacuum(km)
    with km.cursor() as cur:
        cur.execute("SELECT count(*) FROM km_tiers")
        if cur.fetchone()[0] == 0:
            psycopg2.extras.execute_values(
                cur,
                "INSERT INTO km_tiers (log2_m, distance_m, time_min, min_zoom) VALUES %s",
                TIER_SEED,
            )
            log.info("Seeded km_tiers (13-tier pyramid)")
    km.commit()
    drop = None
    names = _replaced_present(km)
    if names:
        drop = threading.Thread(target=_drop_replaced, args=(names,), daemon=True)
        drop.start()
    log.info("Bootstrap complete")
    return drop


def wait_for_source_table(km):
    """Block until the loader has created SRC_TABLE. On a fresh volume the pruner
    bootstraps first, and its first tick would fail on the missing table."""
    waiting = False
    while not _stop:
        with km.cursor() as cur:
            cur.execute("SELECT to_regclass(%s)", (SRC_TABLE,))
            present = cur.fetchone()[0] is not None
        km.commit()
        if present:
            if waiting:
                log.info(f"Source table {SRC_TABLE} present")
            return True
        if not waiting:
            log.info(f"Source table {SRC_TABLE} not present yet — waiting for the loader")
            waiting = True
        _sleep_interruptible(2)
    return False


def load_tiers(km):
    with km.cursor() as cur:
        cur.execute("SELECT log2_m, distance_m, time_min FROM km_tiers ORDER BY log2_m DESC")
        rows = cur.fetchall()
    km.commit()  # a read left open idles in a transaction (see device_units)
    return [{"log2_m": r[0], "distance_m": float(r[1]), "time_min": float(r[2])} for r in rows]


def snapshot_settings(km):
    with km.cursor() as cur:
        cur.execute("SELECT key, value FROM km_settings WHERE key LIKE 'pruner.%%'")
        s = {k: v for k, v in cur.fetchall()}
    km.commit()
    return {
        "enabled": s.get("pruner.enabled", True),
        "tick_s": float(s.get("pruner.tick_seconds", DEFAULT_TICK_S)),
    }


def heartbeat(km, detail):
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_workers (name, last_seen, version, detail)
               VALUES (%s, now(), %s, %s)
               ON CONFLICT (name) DO UPDATE
               SET last_seen = now(), version = EXCLUDED.version, detail = EXCLUDED.detail""",
            (WORKER_NAME, VERSION, json.dumps(detail)),
        )
    km.commit()
    _tick()


# ── device processing ────────────────────────────────────────────────────────


def device_units(km):
    # Distinct (server_id, deviceid) units present in the source — each is pruned
    # independently and keyed that way through km_pruned / km_pruner_state.
    #
    # Skip scan, not DISTINCT: Postgres has no loose index scan, so a plain DISTINCT
    # seq-scans the whole source to find the handful of units. Measured on a large table
    # (the full km_positions, all units): DISTINCT reads many buffers in 7.3 s; the recursive
    # form below walks the (server_id, deviceid, …) index one unit at a time — an
    # index-only scan per step — for 32k buffers in 0.13 s. Cost is O(units), not O(rows).
    #
    # Two things this leans on, both true today:
    #   - server_id and deviceid are NOT NULL. If either ever becomes nullable, the row
    #     comparison below yields NULL, the LATERAL returns no row, and the recursion stops
    #     EARLY — silently dropping every remaining unit from the prune list. Nothing would
    #     error; the pruner would just quietly stop pruning some devices.
    #   - SRC_TABLE has an index with (server_id, deviceid) as a leading prefix (both
    #     km_positions and km_pruned do, via their pkey). Without one this degrades to one
    #     seq scan PER UNIT, which is far worse than the single scan it replaces.
    with km.cursor() as cur:
        cur.execute(
            f"""WITH RECURSIVE u AS (
                    (SELECT server_id, deviceid FROM {SRC_TABLE}
                      ORDER BY server_id, deviceid LIMIT 1)
                  UNION ALL
                    SELECT n.server_id, n.deviceid FROM u,
                      LATERAL (SELECT p.server_id, p.deviceid FROM {SRC_TABLE} p
                                WHERE (p.server_id, p.deviceid) > (u.server_id, u.deviceid)
                                ORDER BY p.server_id, p.deviceid LIMIT 1) n
                )
                SELECT server_id, deviceid FROM u ORDER BY server_id, deviceid"""
        )
        rows = cur.fetchall()
    # End the read: run_backfill blocks on its pool right after this, and a session left
    # idle in a transaction is ended by idle_in_transaction_session_timeout (connect()),
    # which killed a long backfill's parent connection and lost the job's final status.
    km.commit()
    return [(r[0], r[1]) for r in rows]


def load_state(km, server_id, device):
    with km.cursor() as cur:
        cur.execute(
            "SELECT last_processed_id, state FROM km_pruner_state "
            "WHERE server_id = %s AND deviceid = %s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    if not row:
        return 0, {}
    return row[0], (row[1] or {})


# Verbatim source columns we copy 1:1 into km_pruned. longitude/latitude feed
# the algorithm AND build km_pruned.geom at the kept-row insert; speed feeds the
# algorithm only.
_FETCH_COLS = (
    "id, EXTRACT(EPOCH FROM fixtime)::float8 AS epoch, lon AS longitude, lat AS latitude, "
    "fixtime, speed, course, altitude, accuracy, attributes"
)


def _fetch_rows(km, server_id, device, start_epoch, end_epoch):
    """Full source rows (verbatim, clean only) for the window, ordered for the
    machine."""
    where = ["server_id = %s", "deviceid = %s", "is_spike = false", "fixtime < to_timestamp(%s)"]
    params = [server_id, device, end_epoch]
    if start_epoch is not None:
        where.append("fixtime >= to_timestamp(%s)")
        params.append(start_epoch)
    sql = (
        f"SELECT {_FETCH_COLS} FROM {SRC_TABLE} WHERE "
        + " AND ".join(where)
        + " ORDER BY fixtime, id"
    )
    # a server-side cursor: a client-side one holds the whole result in libpq beside the
    # tuples built from it
    with km.cursor(name="band") as cur:
        cur.itersize = 10000
        cur.execute(sql, params)
        return list(cur)


def _context_start(km, server_id, device, commit_start, commit_end, after=None):
    """(epoch, capped): where a band's backward context starts, and whether the row cap left
    rows of the LOOKBACK_S window out. The context starts LOOKBACK_S before commit_start, or at
    the LOOKBACK_ROWS-th clean row before commit_start when that is later.

    The bead `after`, which the band continues from, stays inside a capped context while it is
    within LOOKBACK_S: prune_band credits the rows since that bead from the fetched rows. Once
    the band ends more than keepalive_sec past it a bead is due, and the context starts at
    `after` itself, so the machine counts the keepalive from the archive's bead: from any other
    start the due bead lands late, or (a stop holding more than LOOKBACK_ROWS rows per
    keepalive interval) never. Such a band reads the rows since `after`, however many."""
    floor = commit_start - LOOKBACK_S
    with km.cursor() as cur:
        # the cap's row and the one before it: with nothing before it the cap cuts nothing
        cur.execute(
            f"SELECT fixtime FROM {SRC_TABLE} WHERE server_id = %s AND deviceid = %s "
            "AND is_spike = false AND fixtime >= %s AND fixtime < %s "
            "ORDER BY fixtime DESC OFFSET %s LIMIT 2",
            (server_id, device, _ts(floor), _ts(commit_start), LOOKBACK_ROWS - 1),
        )
        rows = cur.fetchall()
    km.commit()
    if len(rows) < 2:
        return floor, False
    start = _epoch(rows[0][0])
    if after is not None:
        bead = max(floor, _epoch(after[0]))
        due = commit_end - bead > RobustConfig().keepalive_sec
        start = bead if due else min(start, bead)
    return start, start > floor


def _band_end(km, server_id, device, start, end):
    """Where the band that starts at `start` ends: `end`, or the fixtime of the first clean row
    past its BAND_ROWS rows. A band's end is exclusive, so no instant is split."""
    with km.cursor() as cur:
        cur.execute(
            f"SELECT fixtime FROM {SRC_TABLE} WHERE server_id = %s AND deviceid = %s "
            "AND is_spike = false AND fixtime >= %s AND fixtime < %s "
            "ORDER BY fixtime OFFSET %s LIMIT 1",
            (server_id, device, _ts(start), _ts(end), BAND_ROWS),
        )
        row = cur.fetchone()
    km.commit()
    if row is None:
        return end
    # one instant holding more rows than a band: take it whole, the walk has to move
    return max(_epoch(row[0]), start + FIXTIME_RES_S)


def _band_start(km, server_id, device, start, end):
    """_band_end for a walk that goes newest first: `start`, or the fixtime of the BAND_ROWS-th
    clean row before `end`."""
    with km.cursor() as cur:
        cur.execute(
            f"SELECT fixtime FROM {SRC_TABLE} WHERE server_id = %s AND deviceid = %s "
            "AND is_spike = false AND fixtime >= %s AND fixtime < %s "
            "ORDER BY fixtime DESC OFFSET %s LIMIT 1",
            (server_id, device, _ts(start), _ts(end), BAND_ROWS - 1),
        )
        row = cur.fetchone()
    km.commit()
    return start if row is None else min(_epoch(row[0]), end - FIXTIME_RES_S)


def _space_beads(kept, raw, after, src_rows):
    """For a band whose context the row cap shortened: drop the beads that come within
    keepalive_sec of the kept row before them, starting from the bead `after`.

    The machine counts the keepalive from the start of its context. That start moves with every
    band, so in a stop that began before a context longer than keepalive_sec, each band lays
    its beads at new times and one more of them is committed per run. The archive's last row
    holds the cadence instead. A gap-close keep (the last fix before a silence) stays."""
    keepalive = RobustConfig().keepalive_sec
    nxt = {a[0]: float(b[1]) for a, b in zip(src_rows, src_rows[1:])}
    last_key = after
    last_t = None if after is None else _epoch(after[0])
    out = []
    for k in kept:
        key = (raw[k.p.id][4], k.p.id)
        if last_key is None or key > last_key:
            if (
                k.kind == 1
                and last_t is not None
                and k.p.t - last_t <= keepalive
                and nxt.get(k.p.id, k.p.t) - k.p.t <= keepalive
            ):
                continue
            last_key, last_t = key, k.p.t
        out.append(k)
    return out


def _level_input(km, server_id, device, floor, after, raw, src_rows, kept):
    """What assign_levels runs over in a band the row cap shortened: the archive's rows from
    `floor` up to the bead `after` (with no such bead: up to the context), then the machine's.

    A tier gets rows only where the chain has travelled its distance, or waited its time, since
    the tier's last pick. A context cut by the row cap covers less ground and time than
    LOOKBACK_S, and the coarse tiers would starve. The archive's rows are what stays stored up
    to `after`, so with them the chain runs over LOOKBACK_S again. All of them: a filtered
    lead shifts the picks of the tiers above the filter."""
    upto = after[0] if after is not None else src_rows[0][4]
    with km.cursor() as cur:
        cur.execute(
            "SELECT id, EXTRACT(EPOCH FROM fixtime), ST_X(geom), ST_Y(geom), t_log2 IS NOT NULL, "
            "fixtime FROM km_pruned WHERE server_id = %s AND deviceid = %s "
            "AND fixtime >= %s AND fixtime <= %s ORDER BY fixtime, id",
            (server_id, device, _ts(floor), upto),
        )
        rows = cur.fetchall()
    km.commit()
    first = after if after is not None else (upto, src_rows[0][0])
    lead = [
        Kept(Point(r[0], float(r[1]), r[2], r[3], 0.0), int(r[4]))
        for r in rows
        if ((r[5], r[0]) <= first if after is not None else (r[5], r[0]) < first)
    ]
    if after is not None:
        kept = [k for k in kept if (raw[k.p.id][4], k.p.id) > after]
    return lead + kept


# a quote inside a string value is escaped, so only the key itself matches
_IGNITION = re.compile(r'"ignition":\s*(true|false)')


def _point(r):
    # algorithm needs km/h; speed is the only converted value, and only here
    ign = _IGNITION.search(r[9] or "")
    return Point(
        r[0],
        float(r[1]),
        float(r[2]),
        float(r[3]),
        (r[5] or 0.0) * SPEED_FACTOR,
        float(r[8] or 0.0),
        None if ign is None else ign[1] == "true",
    )


def _sample(r):
    """A fetched source row as a value_notes Sample."""
    return sample(r[1], r[5], r[7], r[9], SPEED_FACTOR)


def _note_json(note):
    return json.dumps(encode(note), separators=(",", ":"))


def forward_credit(keys, bead_keys):
    """The claim per committed bead: the clean rows since the previous bead, counted FORWARD,
    as (count, sum of their ids). `keys` are the span's own source rows as (fixtime, id) in
    order, `bead_keys` the committed beads among them. Rows after the last bead are NOT
    credited here: they belong to the next bead, wherever it lands (a later run, or
    close_next). So for any two consecutive beads, the later one claims exactly the clean rows
    between them, which is what archive_gaps checks without any tolerance; the id sum tells
    the same number of different rows apart. Returns ({bead_key: (count, idsum)}, trailing)."""
    rep, run, ids = {}, 0, 0
    for k in keys:
        if k in bead_keys:
            rep[k], run, ids = (run, ids), 0, 0
        else:
            run += 1
            ids += k[1]
    return rep, run


def _epoch(fixtime):
    """Epoch of a stored fixtime (naive UTC, like the column)."""
    return fixtime.replace(tzinfo=timezone.utc).timestamp()


def _ts(epoch):
    """A stored-fixtime value (naive UTC) for an epoch bound. Bounds are compared as
    timestamps, in Python and in SQL alike, so both sides see the same value: an epoch
    float and the database's exact numeric can disagree at a boundary."""
    return datetime.fromtimestamp(epoch, tz=timezone.utc).replace(tzinfo=None)


def _last_bead_before(km, server_id, device, before):
    """The last bead (fixtime, id) strictly before `before` (a (fixtime, id) key, or an epoch
    for "before this instant"); None when there is none."""
    with km.cursor() as cur:
        if isinstance(before, tuple):
            cur.execute(
                "SELECT fixtime, id FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND (fixtime, id) < (%s, %s) ORDER BY fixtime DESC, id DESC LIMIT 1",
                (server_id, device, before[0], before[1]),
            )
        else:
            cur.execute(
                "SELECT fixtime, id FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND fixtime < %s ORDER BY fixtime DESC, id DESC LIMIT 1",
                (server_id, device, _ts(before)),
            )
        row = cur.fetchone()
    km.commit()
    return (row[0], row[1]) if row else None


def prune_band(
    km, server_id, device, commit_start, commit_end, tiers, after=None, close_next=False
):
    """Reprocess [_context_start, commit_end+HORIZON) for context, commit
    the kept points in [commit_start, commit_end) (delete-and-replace the band).
    commit_start may be None (from the beginning). `after`, a bead's (fixtime, id), makes
    the span start right AFTER that bead instead (commit_start is then its epoch): the run
    continues the archive from that bead, so no row between the two is left uncredited.
    `close_next`: the span ends where the next bead's gap begins, every row from there to
    that bead already processed (a gap repair, a newest-first backfill chunk), so that
    bead's credit is set to the clean rows since the span's last bead. True means the
    first bead at or after commit_end; a (fixtime, id) names the bead (a gap repair,
    where two beads can share a fixtime).
    The source is already despiked upstream (km_positions.is_spike=false from the loader),
    so the pruner runs only the robust two-state machine + LOD assignment — no despike
    here. The live-edge 300 s machine horizon still applies, via commit_end
    (process_device_incremental). Returns (kept_committed, max_id, commit_end)."""
    fetch_start, capped = (
        (None, False)
        if commit_start is None
        else _context_start(km, server_id, device, commit_start, commit_end, after)
    )
    src_rows = _fetch_rows(km, server_id, device, fetch_start, commit_end + HORIZON_S)

    lo = None if commit_start is None else _ts(commit_start)
    hi = _ts(commit_end)

    # Closing onto a named bead, the span ends at that bead's key.
    upper = close_next if isinstance(close_next, tuple) else None

    def in_span(r):
        if (r[4], r[0]) >= upper if upper is not None else r[4] >= hi:
            return False
        if after is not None:
            return (r[4], r[0]) > after
        return lo is None or r[4] >= lo

    raw = {r[0]: r for r in src_rows}  # id -> verbatim source row
    commit = []
    if len(src_rows) >= 2:
        kept = prune([_point(r) for r in src_rows], RobustConfig())
        chain = kept
        if capped:
            kept = _space_beads(kept, raw, after, src_rows)
            floor = commit_start - LOOKBACK_S
            chain = _level_input(km, server_id, device, floor, after, raw, src_rows, kept)
        levels = assign_levels(chain, tiers)
        commit = [k for k in kept if in_span(raw[k.p.id])]
    span_keys = [(r[4], r[0]) for r in src_rows if in_span(r)]
    rep, _trailing = forward_credit(span_keys, {(raw[k.p.id][4], k.p.id) for k in commit})

    # Value notes over the same partition as the claim: a bead's note covers exactly the clean
    # rows its skipped_points counts, so the rows after the span's last bead are the next
    # bead's (a later run, or close_next below). The bead the span continues from (`after`)
    # is the first host's neighbour; with none known the first host is compared alone.
    notes, prev = {}, None
    if after is not None and after[1] in raw and raw[after[1]][4] == after[0]:
        prev = _sample(raw[after[1]])
    if commit:
        span = [r for r in src_rows if in_span(r)]
        host_ids = {k.p.id for k in commit}
        by_idx = band_notes(span, [r[0] in host_ids for r in span], prev, read=_sample)
        notes = {span[i][0]: _note_json(n) for i, n in by_idx.items()}

    # 1:1 copy: every value comes straight from the source row; the pruner only appends
    # server_id + the two LOD tags + the claim. r = (id, epoch, lon, lat, fixtime,
    # speed, course, altitude, accuracy, attributes); km_pruned.geom is built here from
    # lon/lat — the first place the pipeline needs a geometry.
    rows = []
    for k in commit:
        r = raw[k.p.id]
        d, t = levels[k.p.id]
        rows.append(
            (
                server_id,
                r[0],
                device,
                r[4],
                r[2],
                r[3],
                r[5],
                r[6],
                r[7],
                r[8],
                r[9],
                d,
                t,
                *rep.get((r[4], r[0]), (0, 0)),
                notes.get(r[0]),
            )
        )

    # The delete uses the same timestamp bounds as in_span, so a bead on a bound is either
    # deleted and rewritten or left alone, never both.
    with km.cursor() as cur:
        if upper is not None:
            low_sql, low_args = (
                ("(fixtime, id) > (%s, %s)", [after[0], after[1]])
                if after is not None
                else ("fixtime >= %s", [lo])
                if commit_start is not None
                else ("true", [])
            )
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                f"AND {low_sql} AND (fixtime, id) < (%s, %s)",
                (server_id, device, *low_args, upper[0], upper[1]),
            )
        elif after is not None:
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND (fixtime, id) > (%s, %s) AND fixtime < %s",
                (server_id, device, after[0], after[1], hi),
            )
        elif commit_start is None:
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s AND fixtime < %s",
                (server_id, device, hi),
            )
        else:
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND fixtime >= %s AND fixtime < %s",
                (server_id, device, lo, hi),
            )
        if rows:
            psycopg2.extras.execute_values(
                cur,
                "INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, course, "
                "altitude, accuracy, attributes, d_log2, t_log2, skipped_points, skipped_idsum, "
                "att_compressed) VALUES %s",
                rows,
                template="(%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)",
                page_size=1000,
            )
        if close_next:
            # The next bead claims every clean row between the span's last bead (or the
            # span's start) and itself: the span's trailing run plus the rows up to that
            # bead, which the run that wrote it processed.
            if commit:
                last = max((raw[k.p.id][4], k.p.id) for k in commit)
                start_sql, start_args = "(p.fixtime, p.id) > (%s, %s)", [last[0], last[1]]
            elif after is not None:
                start_sql, start_args = "(p.fixtime, p.id) > (%s, %s)", [after[0], after[1]]
            elif commit_start is not None:
                start_sql, start_args = "p.fixtime >= %s", [lo]
            else:
                start_sql, start_args = "true", []
            if isinstance(close_next, tuple):
                next_sql, next_args = "(fixtime, id) = (%s, %s)", [close_next[0], close_next[1]]
            else:
                next_sql, next_args = "fixtime >= %s", [hi]
            cur.execute(
                f"""UPDATE km_pruned n SET (skipped_points, skipped_idsum) = (
                       SELECT count(*), coalesce(sum(p.id), 0) FROM {SRC_TABLE} p
                       WHERE p.server_id = n.server_id AND p.deviceid = n.deviceid
                         AND p.is_spike = false AND {start_sql}
                         AND (p.fixtime, p.id) < (n.fixtime, n.id))
                    WHERE (n.server_id, n.deviceid, n.id) = (
                       SELECT server_id, deviceid, id FROM km_pruned
                       WHERE server_id = %s AND deviceid = %s AND {next_sql}
                       ORDER BY fixtime, id LIMIT 1)
                    RETURNING n.fixtime, n.id""",
                (*start_args, server_id, device, *next_args),
            )
            closed = cur.fetchone()
            if closed is not None:
                # that bead's note covers the same rows as its new claim
                if commit:
                    prev = _sample(raw[last[1]])
                cur.execute(
                    f"SELECT {_FETCH_COLS} FROM {SRC_TABLE} p WHERE p.server_id = %s "
                    f"AND p.deviceid = %s AND p.is_spike = false AND {start_sql} "
                    "AND (p.fixtime, p.id) <= (%s, %s) ORDER BY p.fixtime, p.id",
                    (server_id, device, *start_args, closed[0], closed[1]),
                )
                gap_rows = cur.fetchall()
                if gap_rows and (gap_rows[-1][4], gap_rows[-1][0]) == tuple(closed):
                    flags = [False] * (len(gap_rows) - 1) + [True]
                    got = band_notes(gap_rows, flags, prev, read=_sample)
                    cur.execute(
                        "UPDATE km_pruned SET att_compressed = %s::jsonb "
                        "WHERE (server_id, deviceid, id) = (%s, %s, %s)",
                        (
                            _note_json(got[len(gap_rows) - 1]) if got else None,
                            server_id,
                            device,
                            closed[1],
                        ),
                    )
    max_id = max((k.p.id for k in commit), default=None)
    return len(commit), max_id, commit_end


def save_state(km, server_id, device, max_id, last_fixtime, extra):
    # The values are merged into the stored state: the archive check keeps its place and its
    # result there (_save_verify), and a replace erased them on every batch of new data.
    # last_fixtime is GREATEST-merged on top so out-of-order chunk commits (newest-first
    # backfill, parallel devices) never regress the incremental resume cursor —
    # it always ends at the newest fix processed. Other values passed take the
    # latest write. GREATEST ignores NULLs, so a first-ever insert is fine.
    state = {"last_fixtime": last_fixtime, **extra}
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_pruner_state (server_id, deviceid, last_processed_id, state, updated_at)
               VALUES (%s, %s, %s, %s, now())
               ON CONFLICT (server_id, deviceid) DO UPDATE
               SET last_processed_id = GREATEST(km_pruner_state.last_processed_id, EXCLUDED.last_processed_id),
                   state = jsonb_set(
                       km_pruner_state.state || EXCLUDED.state, '{last_fixtime}',
                       to_jsonb(GREATEST(
                           (km_pruner_state.state->>'last_fixtime')::float,
                           (EXCLUDED.state->>'last_fixtime')::float)),
                       true),
                   updated_at = now()""",
            (server_id, device, max_id or 0, json.dumps(state)),
        )
    km.commit()


def commit_ceiling(despiked, state, now_ts):
    """The incremental commit ceiling and the idle clock it rides on, as a PURE function of
    (despiked, pruner_state, now_ts). ceiling = min(now - HORIZON_S, data_cap): a band edge
    must keep HORIZON_S of DATA context beyond it — past `despiked` rows are invisible
    (is_spike NULL), so despite prune_band's +HORIZON_S context fetch, ceiling==despiked is
    ZERO future context and a band cut mid motion-onset drops the whole pending run as a
    stub (never re-detected, skipped_points folds the dropped rows
    into the last bead so recon balances). data_cap holds HORIZON_S back while despiked
    advances and releases to just past despiked, its last row included, once it has been
    static for IDLE_S (the stream ended, its tail is final). Returns (ceiling, seen,
    seen_at): process_device_incremental persists seen/seen_at as the idle clock,
    run_reprune uses only the ceiling to bound its span."""
    prev_seen, prev_seen_at = state.get("despiked_seen"), state.get("despiked_seen_at")
    if prev_seen is None or despiked > prev_seen:
        seen, seen_at = despiked, now_ts
    else:
        seen, seen_at = prev_seen, prev_seen_at if prev_seen_at is not None else now_ts
    # despiked is the newest clean row's own fixtime and a band is half-open (prune_band:
    # fixtime < commit_end), so the escape ends one microsecond (the column's resolution)
    # past it: a cap AT despiked left the stream's last row uncommitted until a newer fix
    # arrived (a keepalive bead waited for a much later fix).
    data_cap = despiked + FIXTIME_RES_S if now_ts - seen_at >= IDLE_S else despiked - HORIZON_S
    return min(now_ts - HORIZON_S, data_cap), seen, seen_at


def process_device_incremental(km, server_id, device, tiers, now_ts):
    """Returns (kept, front_behind, ceiling); ceiling is None when despiked is None."""
    # Never advance past the loader's clean (despiked) watermark. The source is
    # is_spike=false, so for a device the catch-up loader hasn't despiked up to the live
    # edge yet, pruning to `horizon` would commit nothing but still march last_fixtime to
    # the live edge over undelivered data — poisoning recent_lo so the backfill front
    # then reads "complete" with the history unpruned (the 4% bug).
    despiked = loader_despiked(km, server_id, device)
    if despiked is None:
        # Nothing despiked yet (no loader state — fresh boot's first minutes, or a device
        # the loader hasn't touched). "No cap" here let first-touch commit an empty band
        # at the live edge and GREATEST-merge a never-regressing front months above the
        # data (the rebuild race). Nothing is despiked,
        # so there is nothing to prune — wait for the loader.
        return 0, False, None
    _, state = load_state(km, server_id, device)
    last_fixtime = state.get("last_fixtime")
    # Commit ceiling holds HORIZON_S of DATA past the band edge (the data-holdback + IDLE_S
    # escape now live in commit_ceiling, shared with run_reprune's span bound). prev_seen is
    # still read here for the resume-reopen test below; seen/seen_at ride the idle clock.
    prev_seen, prev_seen_at = state.get("despiked_seen"), state.get("despiked_seen_at")
    ceiling, seen, seen_at = commit_ceiling(despiked, state, now_ts)
    # First touch anchors on the CEILING, not the horizon: same thing for a live device,
    # but a device whose data ended long ago has ceiling << horizon — anchored at
    # horizon-INITIAL_S it started above the ceiling, returned before save_state ever
    # ran, and the front never armed (all its pruning ground through the slow
    # prune_gaps path forever).
    commit_start = last_fixtime if last_fixtime is not None else (ceiling - INITIAL_S)
    # Stream resumed after an idle-finalized tail (front sits AT the old despiked and
    # new data arrived): re-open HORIZON_S below the front so the finalized tail —
    # possibly a mid-motion stub, committed then without future context — is
    # delete-and-replaced now that context exists.
    if last_fixtime is not None and prev_seen is not None:
        if last_fixtime >= prev_seen and despiked > prev_seen:
            commit_start = last_fixtime - HORIZON_S
    seen_extra = {"despiked_seen": seen, "despiked_seen_at": seen_at}
    if commit_start >= ceiling:
        # No band, but persist a moved idle clock (armed devices only): without this
        # a stream that ends inside the holdback re-seeds seen_at every tick and the
        # IDLE_S escape never fires.
        if last_fixtime is not None and (seen, seen_at) != (prev_seen, prev_seen_at):
            save_state(km, server_id, device, 0, last_fixtime, {"last_run": now_ts, **seen_extra})
        return 0, False, ceiling
    # Bound the band: a months-behind front in ONE prune_band means an unbounded
    # _fetch_rows fetchall (10 workers x millions of rows) and no commit until the
    # whole range is done — a restart lost it all. Per-band commits make progress
    # durable (last_fixtime is GREATEST-merged per band); the pump re-dispatches
    # while front_behind.
    band_end_cap = _band_end(
        km, server_id, device, commit_start, min(ceiling, commit_start + BACKFILL_DAYS * 86400)
    )
    # Continue right after the archive's last bead when it is within the lookback: the rows
    # between it and the front were seen by the last run without a bead, and are credited
    # forward to this run's first bead (forward_credit). A bead further back means a gap in
    # between, which archive_gaps finds and repairs; this run then starts at the front.
    prev = _last_bead_before(km, server_id, device, commit_start)
    near = prev is not None and _epoch(prev[0]) >= commit_start - LOOKBACK_S
    after = prev if near else None
    n, max_id, band_end = prune_band(
        km, server_id, device, commit_start, band_end_cap, tiers, after=after
    )
    km.commit()
    save_state(
        km, server_id, device, max_id, band_end, {"last_run": now_ts, "last_kept": n, **seen_extra}
    )
    return n, band_end_cap < ceiling, ceiling  # front_behind: more history below the ceiling


# ── jobs ─────────────────────────────────────────────────────────────────────


JOB_KINDS = ["pruner.run", "pruner.backfill", "pruner.reprune"]
ABANDONED = {"error": "abandoned: worker restarted or lost its connection"}
# The final status of a job is written whatever became of the connection: this many tries,
# each connecting within FINISH_CONNECT_S, all of them inside Docker's 10 s stop grace.
FINISH_TRIES = 3
FINISH_CONNECT_S = 2


def _worker_tag():
    return f"{WORKER_NAME}@{os.uname().nodename}"


def claim_job(km):
    with km.cursor() as cur:
        cur.execute(
            """UPDATE km_jobs SET status='running', worker=%s, started_at=now()
               WHERE id = (SELECT id FROM km_jobs
                           WHERE kind = ANY(%s) AND status='queued'
                           ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id, kind, params""",
            (_worker_tag(), JOB_KINDS),
        )
        row = cur.fetchone()
    km.commit()
    return row  # (id, kind, params) or None


def fail_orphans(km, worker=None):
    """Mark failed the pruner jobs left 'running' by a run that never wrote their status: at
    startup any of them (there is one pruner), in the loop between jobs this worker's
    (`worker`), since it runs one job at a time and always ends it. Never requeued:
    requeueing is a human decision."""
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_jobs SET status = 'failed', finished_at = now(), result = %s "
            "WHERE kind = ANY(%s) AND status = 'running' AND (%s::text IS NULL OR worker = %s) "
            "RETURNING id",
            (json.dumps(ABANDONED), JOB_KINDS, worker, worker),
        )
        ids = [r[0] for r in cur.fetchall()]
    km.commit()
    if ids:
        log.warning(f"jobs {ids} were left running: marked failed (abandoned)")
    return ids


def job_cancelled(km, job_id):
    with km.cursor() as cur:
        cur.execute("SELECT status FROM km_jobs WHERE id = %s", (job_id,))
        row = cur.fetchone()
    km.commit()
    return row and row[0] == "cancel_requested"


def finish_job(km, job_id, status, result):
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_jobs SET status=%s, finished_at=now(), result=%s WHERE id=%s",
            (status, json.dumps(result), job_id),
        )
    km.commit()


def merge_progress(p, progress, device=None):
    """km_jobs.progress after one write: `progress` replaces top-level keys, `device` (key,
    entry) replaces that device's entry under "devices", and `pct`, the one value the
    Services page shows, is recomputed as the walked share (each entry's `frac`) summed over
    the job's `of` devices."""
    p = {**(p or {}), **progress}
    if device is not None:
        p["devices"] = {**p.get("devices", {}), device[0]: device[1]}
    devices = p.get("devices", {})
    of = p.get("of") or len(devices)
    if of:
        p["pct"] = round(100 * sum(d.get("frac", 0) for d in devices.values()) / of, 1)
    return p


def job_progress(km, job_id, progress, device=None):
    # One write per chunk: advance job progress AND refresh the worker heartbeat, so
    # liveness tracks the chunk cadence (~30 s) during a multi-hour job rather than going
    # stale until the job ends (the main-loop heartbeat is per tick). Merged, never
    # replaced: the parent and every backfill worker write into the same row, one at a
    # time under its row lock.
    with km.cursor() as cur:
        cur.execute("SELECT progress FROM km_jobs WHERE id = %s FOR UPDATE", (job_id,))
        row = cur.fetchone()
        if row is not None:
            cur.execute(
                "UPDATE km_jobs SET progress = %s WHERE id = %s",
                (json.dumps(merge_progress(row[0], progress, device)), job_id),
            )
        cur.execute("UPDATE km_workers SET last_seen=now() WHERE name=%s", (WORKER_NAME,))
    km.commit()


def finish_job_safely(km, job_id, status, result):
    """Write a job's final status whatever the run left of the connection, and return the
    connection to go on with. A failed run can leave km in an aborted transaction, or closed
    (Postgres ends a session idle in a transaction for longer than
    idle_in_transaction_session_timeout): roll back ignoring errors, connect again when
    closed, try FINISH_TRIES times. Its own bounded connect(), not connect_with_retry(),
    which gives up once _stop is set: exactly when a job ends on SIGTERM."""
    for attempt in range(1, FINISH_TRIES + 1):
        try:
            if km is not None and not km.closed:
                try:
                    km.rollback()
                except psycopg2.Error:
                    pass
            if km is None or km.closed:
                km = connect(timeout=FINISH_CONNECT_S)
            finish_job(km, job_id, status, result)
            return km
        except psycopg2.Error as e:
            log.error(f"Job #{job_id}: writing {status} failed ({attempt}/{FINISH_TRIES}): {e!r}")
            if attempt < FINISH_TRIES:
                time.sleep(1)
    log.error(f"Job #{job_id}: {status} not written; fail_orphans will mark it abandoned")
    return km


def _first_row(km, server_id, device):
    """Epoch of the device's first clean row; None without one."""
    with km.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM {SRC_TABLE} "
            "WHERE server_id = %s AND deviceid = %s AND is_spike = false",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()  # a read left open idles in a transaction (see device_units)
    return float(row[0]) if row and row[0] is not None else None


def _newest_row(km, server_id, device):
    """Epoch of the device's newest source row, checked for jumps or not; None without rows."""
    with km.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM max(fixtime)) FROM {SRC_TABLE} "
            "WHERE server_id = %s AND deviceid = %s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    return float(row[0]) if row and row[0] is not None else None


def _backfill_reach(km, server_id, device, from_ts, horizon, now_ts):
    """(top, share) of one device's backfill. top: where its walk begins, the ceiling of the
    incremental path (commit_ceiling), so the stored front never passes rows the loader has
    still to check; from_ts when there is nothing to walk. share: how much of the device's
    rows in the job's range the check has reached, the `frac` of a completed walk."""
    despiked = loader_despiked(km, server_id, device)
    top = from_ts
    if despiked is not None:
        _, state = load_state(km, server_id, device)
        # the idle clock is read only: the incremental path owns it
        top = max(from_ts, commit_ceiling(despiked, state, now_ts)[0])
    newest = _newest_row(km, server_id, device)
    end = from_ts if newest is None else min(horizon, newest)
    if end <= from_ts:
        return top, 1.0
    checked = from_ts if despiked is None else max(from_ts, despiked)
    return top, 1.0 - max(0.0, end - checked) / (end - from_ts)


def _overclaims(km, server_id, device, bead):
    """Whether the bead (fixtime, id) counts more dropped rows than the input still has since
    the bead before it: its claim and value note cover rows nothing can give back."""
    prev = _last_bead_before(km, server_id, device, bead)
    low_sql, low_args = ("(fixtime, id) > (%s, %s)", prev) if prev else ("true", ())
    with km.cursor() as cur:
        cur.execute(
            f"""SELECT coalesce(skipped_points, 0) > (
                   SELECT count(*) FROM {SRC_TABLE} WHERE server_id = %s AND deviceid = %s
                      AND is_spike = false AND {low_sql} AND (fixtime, id) < (%s, %s))
                  FROM km_pruned
                 WHERE server_id = %s AND deviceid = %s AND (fixtime, id) = (%s, %s)""",
            (server_id, device, *low_args, *bead, server_id, device, *bead),
        )
        found = cur.fetchone()[0]
    km.commit()
    return found


def _claims_hold(km, server_id, device, after, lo, hi, closing):
    """Inside the transaction of a written piece (no commit here): whether its beads account
    for every clean row they span, each row being a bead or in exactly one bead's claim. The
    span runs from the bead `after` (without one: from `lo`, None: the beginning) to the
    bead `closing`, or without that to the last bead before `hi`; rows past it are a later
    bead's."""
    where, args = ["server_id = %s", "deviceid = %s"], [server_id, device]
    if after is not None:
        where.append("(fixtime, id) > (%s, %s)")
        args += after
    elif lo is not None:
        where.append("fixtime >= %s")
        args.append(_ts(lo))
    with km.cursor() as cur:
        end = closing
        if end is None:
            cur.execute(
                f"SELECT fixtime, id FROM km_pruned WHERE {' AND '.join(where)} "
                "AND fixtime < %s ORDER BY fixtime DESC, id DESC LIMIT 1",
                (*args, _ts(hi)),
            )
            end = cur.fetchone()
            if end is None:
                return True
        span = " AND ".join([*where, "(fixtime, id) <= (%s, %s)"])
        args += end
        # an anti join, and no nested loops: the planner may expect ONE row and then scans
        # every bead for every row (see archive_gaps). LOCAL: ends with the piece
        cur.execute("SET LOCAL enable_nestloop = off")
        cur.execute(
            f"""SELECT (SELECT count(*) FROM {SRC_TABLE} p WHERE {span} AND is_spike = false
                           AND NOT EXISTS (SELECT 1 FROM km_pruned b WHERE b.server_id = p.server_id
                                 AND b.deviceid = p.deviceid AND b.id = p.id
                                 AND b.fixtime = p.fixtime))
                 = (SELECT coalesce(sum(skipped_points), 0) FROM km_pruned WHERE {span})""",
            (*args, *args),
        )
        return cur.fetchone()[0]


def _swap_piece(km, server_id, device, lo, hi, first, tiers):
    """One piece of a backfill: prune the rows from the last bead before `lo` up to `hi`
    again and swap the beads in one transaction, checked before its commit. `first` is the
    device's first clean row: the archive before it stays and is continued from. Returns
    (kept, max_id); raises, with the archive as it was, when the claims do not add up."""
    after = _last_bead_before(km, server_id, device, lo)
    if lo <= first:
        # the first bead on the rows may count rows that are gone: then it stays as well
        head = _first_bead_after(km, server_id, device, first - FIXTIME_RES_S)
        if head and head[0] < _ts(hi) and _overclaims(km, server_id, device, head):
            after = head
    start = _epoch(after[0]) if after else None if lo <= first else lo
    closing = _first_bead_after(km, server_id, device, hi - FIXTIME_RES_S)
    # a claim that counts rows that are gone is not set again
    keep_claim = closing is not None and _overclaims(km, server_id, device, closing)
    if keep_claim:
        closing = None
    # twice: rows may be checked for jumps between the reading and the counting
    for _ in range(2):
        n, max_id, _end = prune_band(
            km,
            server_id,
            device,
            start,
            hi,
            tiers,
            after=after,
            close_next=not keep_claim,
        )
        if _claims_hold(km, server_id, device, after, start, hi, closing):
            km.commit()
            return n, max_id
        km.rollback()
    raise RuntimeError(
        f"device {server_id}/{device}, {_ts(lo)} to {_ts(hi)}: the thinned positions do not "
        "add up to the input positions, that part was left as it was"
    )


def _device_backfill(args):
    """Pool worker: one device, NEWEST-first chunks, own DB connections (never
    share the parent's across a fork). Newest-first so the recent data a user
    watches fills first. The walk ends at the device's first clean row: what the archive
    holds before it is all there is of it. A chunk with such a bead further up stays as it
    is (_span_reaped). Every chunk: checks cancel, and writes the device's share of its
    range walked into the job's progress (job_progress, which also refreshes the shared
    worker heartbeat), so a long device shows progress before it completes. Returns
    (unit, kept, frac, left): frac is None when a cancel stopped the walk above its end,
    left counts the chunks left as they are."""
    server_id, device, from_ts, horizon, chunk, tiers, job_id, now_ts = args
    km = connect()
    kept = left = 0
    key = f"{server_id}/{device}"
    try:
        first = _first_row(km, server_id, device)
        if first is None:
            return (server_id, device), 0, 0.0, 0
        floor = first if from_ts is None else max(from_ts, first)
        top, share = _backfill_reach(km, server_id, device, floor, horizon, now_ts)
        hi = top
        while hi > floor:
            with km.cursor() as cur:
                cur.execute("SELECT status FROM km_jobs WHERE id = %s", (job_id,))
                row = cur.fetchone()
            km.commit()
            if not row or row[0] == "cancel_requested":
                break
            lo = _band_start(km, server_id, device, max(hi - chunk, floor), hi)
            max_id = None
            if _span_reaped(km, server_id, device, (_ts(lo),), (_ts(hi - FIXTIME_RES_S),)):
                left += 1
            else:
                n, max_id = _swap_piece(km, server_id, device, lo, hi, first, tiers)
                kept += n
            # GREATEST-merged cursor → the newest chunk (first) sets resume=horizon
            save_state(km, server_id, device, max_id, hi, {"last_run": now_ts, "backfill": True})
            hi = lo
            walked = share * (top - lo) / (top - floor)
            job_progress(km, job_id, {}, device=(key, {"frac": round(walked, 4), "kept": kept}))
    finally:
        km.close()
    return (server_id, device), kept, round(share, 4) if hi <= floor else None, left


def run_backfill(km, job_id, params, tiers, now_ts):
    """Parallel by device (devices are independent): a pool of PARALLELISM
    processes, each owning one device end-to-end, newest-first. All cores fill
    different devices' recent data at once instead of one device at a time on one
    core. Each device is walked from its own ceiling down (_backfill_reach) to
    params.from_fixtime or its first clean row: one with nothing checked yet is left
    alone, its front unset. Each worker self-checks cancel + writes its device's progress
    per chunk; the parent aggregates as devices complete and terminates the pool on cancel.
    A failed progress write ends the job with an error that names the devices already
    completed."""
    horizon = now_ts - HORIZON_S
    units = device_units(km)
    want = set(params.get("device_ids") or [])
    if want:
        units = [(s, d) for (s, d) in units if d in want]
    if not units:
        return "done", {"kept": 0, "devices": 0, "left": 0}
    from_ts = params.get("from_fixtime")
    chunk = BACKFILL_DAYS * 86400
    n_proc = max(1, min(PARALLELISM, len(units)))
    tasks = [(s, d, from_ts, horizon, chunk, tiers, job_id, now_ts) for (s, d) in units]
    log.info(f"backfill: {len(units)} units over {n_proc} procs, newest-first, from {from_ts}")

    total_kept = total_left = 0
    done = 0
    job_progress(km, job_id, {"devices_done": 0, "of": len(units), "kept": 0})
    # spawn (not fork): a fresh interpreter per worker, so no inherited libpq
    # connections to corrupt — each worker opens its own in _device_backfill.
    # _worker_init so terminate() on cancel can actually kill workers.
    with mp.get_context("spawn").Pool(n_proc, initializer=_worker_init) as pool:
        for unit, kept, frac, left in pool.imap_unordered(_device_backfill, tasks):
            total_kept += kept
            total_left += left
            done += 1
            key = f"{unit[0]}/{unit[1]}"
            entry = None if frac is None else (key, {"frac": frac, "kept": kept})
            top = {"devices_done": done, "of": len(units), "kept": total_kept, "last_device": unit}
            try:
                job_progress(km, job_id, top, device=entry)
            except psycopg2.Error as e:
                raise RuntimeError(
                    f"device {unit[0]}/{unit[1]} completed ({kept} kept; {done} of {len(units)} "
                    f"devices done, {total_kept} kept), only the progress write failed: {e!r}"
                ) from e
            _tick()
            if _stop or job_cancelled(km, job_id):
                pool.terminate()
                return "cancelled", {"kept": total_kept, "devices_done": done, "left": total_left}
    return "done", {"kept": total_kept, "devices": len(units), "left": total_left}


def loader_despiked(km, server_id, device):
    """The loader's despiked (clean) watermark for this device, as an epoch — the
    fixtime up to which is_spike is RESOLVED. The pruner must never advance past it:
    the source filter is is_spike=false, so capping on the loader's raw backfill_at
    (which leads despiked by the despike defer, and during catch-up by months) lets the
    front march over not-yet-clean rows, find nothing, advance anyway, and outrun the
    loader. None if no loader state (then no cap)."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT EXTRACT(EPOCH FROM despiked_fixtime) FROM km_loader_state "
            "WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        r = cur.fetchone()
    km.commit()
    return float(r[0]) if r and r[0] is not None else None


def loader_sweeping_archive(km, server_id, device):
    """Whether the loader is still sweeping rows in below the archive's newest bead. The
    loader is catching up by its own test (run_tick: cursor < target): cursor =
    km_loader_state.backfill_at, or the despiked frontier while it is unarmed
    (_resolve_cursor), target = km_devices.last_fixtime. Rows from the cursor up are not all
    loaded yet (a first load, a widened coverage swept again from its floor), so a gap there
    holds only part of its rows. Every gap ends at or below the newest bead: with that bead
    below the cursor (a live device a poll behind its target, a first load the pruner
    follows) every gap is whole. A push unit (source <> 'traccar') is never swept."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT d.source, coalesce(s.backfill_at, s.despiked_fixtime), "
            "d.last_fixtime AT TIME ZONE 'UTC', (SELECT max(p.fixtime) FROM km_pruned p "
            "WHERE p.server_id = d.server_id AND p.deviceid = d.device_id) FROM km_devices d "
            "LEFT JOIN km_loader_state s ON s.server_id = d.server_id AND s.deviceid = d.device_id "
            "WHERE d.server_id = %s AND d.device_id = %s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    if row is None:
        return False
    source, cursor, target, newest = row
    catching_up = source == "traccar" and None not in (cursor, target) and cursor < target
    return catching_up and newest is not None and newest >= cursor


def _first_bead_after(km, server_id, device, after):
    """The first bead (fixtime, id) past the epoch `after`, or None."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT fixtime, id FROM km_pruned WHERE server_id = %s AND deviceid = %s "
            "AND fixtime > %s ORDER BY fixtime, id LIMIT 1",
            (server_id, device, _ts(after)),
        )
        row = cur.fetchone()
    km.commit()
    return (row[0], row[1]) if row else None


# Beads (alias b) whose input rows were taken out on purpose: an import's, while its file is
# being or has been taken out, or is gone. Any other bead without an input row is all that
# is left of that fix, an import's too (the loader reaps a history window).
TAKEN_OUT = """(coalesce(b.attributes, '') LIKE '%%"import"%%' AND NOT EXISTS (
    SELECT 1 FROM km_file_import f
     WHERE f.id = substring(b.attributes FROM '"import":"f([0-9]+)"')::bigint
       AND f.status NOT IN ('remove', 'removing', 'removed')))"""


def _span_reaped(km, server_id, device, start, end):
    """Whether a bead in [start, end] (None: unbounded) has only the archive left of it.
    Re-pruning such a span would replace archive rows nothing can rebuild."""
    with km.cursor() as cur:
        # as in archive_gaps: without good statistics a nested loop reads every row per bead
        cur.execute("SET LOCAL enable_nestloop = off")
        cur.execute(
            f"""SELECT EXISTS (SELECT 1 FROM km_pruned b
                 WHERE b.server_id = %s AND b.deviceid = %s
                   AND b.fixtime >= coalesce(%s, '-infinity'::timestamp)
                   AND b.fixtime <= coalesce(%s, 'infinity'::timestamp)
                   AND NOT {TAKEN_OUT}
                   AND NOT EXISTS (SELECT 1 FROM {SRC_TABLE} p WHERE p.server_id = b.server_id
                         AND p.deviceid = b.deviceid AND p.id = b.id))""",
            (server_id, device, start and start[0], end and end[0]),
        )
        found = cur.fetchone()[0]
    km.commit()
    return found


def reprune_span(km, server_id, device, tiers, frm, to, now_ts):
    """Re-prune the archive between the beads around [frm, to] (epochs) from the input rows:
    what an import added there is archived, what a taken out import left there is dropped.
    The bounding beads stay; repair_gap does the work. Returns the beads written, or None
    when part of the span has only its archive left."""
    start = _last_bead_before(km, server_id, device, frm)
    end = _first_bead_after(km, server_id, device, to)
    if _span_reaped(km, server_id, device, start, end):
        return None
    with km.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM {SRC_TABLE} "
            "WHERE server_id = %s AND deviceid = %s AND is_spike = false",
            (server_id, device),
        )
        first = cur.fetchone()[0]
        cur.execute(
            "SELECT EXISTS (SELECT 1 FROM km_pruned WHERE server_id = %s AND deviceid = %s)",
            (server_id, device),
        )
        archived = cur.fetchone()[0]
    km.commit()
    if not archived:
        return 0  # no archive yet: the incremental run and the archive check start it
    if end is not None:
        if start is None and (first is None or float(first) >= _epoch(end[0])):
            # no rows left before the closing bead: only beads to drop
            n, _max_id, _ = prune_band(
                km, server_id, device, None, _epoch(end[0]), tiers, close_next=end
            )
            km.commit()
            return n
        return repair_gap(km, server_id, device, tiers, start, end, float("inf"))[0]
    despiked = loader_despiked(km, server_id, device)
    if despiked is None:
        return 0
    _, state = load_state(km, server_id, device)
    ceiling = max(commit_ceiling(despiked, state, now_ts)[0], to + 1)
    after, kept = start, 0
    lo = _epoch(start[0]) if start else min(frm, frm if first is None else float(first))
    while lo < ceiling:
        step_end = _band_end(km, server_id, device, lo, min(ceiling, lo + BACKFILL_DAYS * 86400))
        n, _max_id, _ = prune_band(km, server_id, device, lo, step_end, tiers, after=after)
        km.commit()
        kept += n
        if n:
            after = _last_bead_before(km, server_id, device, step_end)
            lo = _epoch(after[0]) if _epoch(after[0]) > lo else step_end
        else:
            lo = step_end
        _tick()
    return kept


def run_reprune(km, job_id, params, tiers, now_ts):
    """pruner.reprune {server_id, device_id, from, to, import}: re-prune a span an import
    added to or was taken out of (reprune_span)."""
    server_id, device = params["server_id"], int(params["device_id"])
    if loader_sweeping_archive(km, server_id, device):
        return "failed", {"error": "the loader is still loading this device"}
    kept = reprune_span(
        km, server_id, device, tiers, float(params["from"]), float(params["to"]), now_ts
    )
    if kept is None:
        return "failed", {"error": "only the archive holds part of this span: left as it is"}
    return "done", {"kept": kept}


def _save_verify(km, server_id, device, values):
    """Merge the verification pass's place into km_pruner_state.state. It is only a place to
    resume from: lost, the next pass starts at the archive's first bead again."""
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_pruner_state SET state = coalesce(state, '{}'::jsonb) || %s::jsonb "
            "WHERE server_id = %s AND deviceid = %s",
            (json.dumps(values), server_id, device),
        )
    km.commit()


def _move_credit(km, server_id, device, src, dst, n):
    """Move n of credit from bead src to bead dst (both (fixtime, id)). Only old archives
    need it, whose beads have no id sum; the two keep none."""
    with km.cursor() as cur:
        for key, delta in ((src, -n), (dst, n)):
            cur.execute(
                "UPDATE km_pruned SET skipped_points = coalesce(skipped_points, 0) + %s, "
                "skipped_idsum = NULL "
                "WHERE server_id = %s AND deviceid = %s AND (fixtime, id) = (%s, %s)",
                (delta, server_id, device, key[0], key[1]),
            )
    km.commit()


def repair_gap(km, server_id, device, tiers, start, end, deadline):
    """Re-prune the rows strictly between bead `start` (None: the archive's first gap) and
    bead `end`, oldest first in BACKFILL_DAYS steps, each step continuing right after the
    last bead the previous one wrote. The last step closes onto `end` (close_next). The two
    beads themselves are never touched. Returns (kept, finished)."""
    if start is None:
        with km.cursor() as cur:
            cur.execute(
                f"SELECT min(fixtime) FROM {SRC_TABLE} WHERE server_id = %s AND deviceid = %s "
                "AND is_spike = false AND (fixtime, id) < (%s, %s)",
                (server_id, device, end[0], end[1]),
            )
            first = cur.fetchone()[0]
        km.commit()
        if first is None:
            return 0, True
        lo = _epoch(first)
    else:
        lo = _epoch(start[0])
    hi = _epoch(end[0])
    after, kept = start, 0
    # The archive's first gap starts at the first row: "from the beginning" (None), as an
    # epoch bound could round past that row.
    from_start = start is None
    while True:
        step_end = _band_end(km, server_id, device, lo, min(hi, lo + BACKFILL_DAYS * 86400))
        closing = step_end >= hi
        n, _max_id, _ = prune_band(
            km,
            server_id,
            device,
            None if from_start and after is None else lo,
            step_end,
            tiers,
            after=after,
            close_next=end if closing else False,
        )
        km.commit()
        kept += n
        if closing:
            return kept, True
        if n == 0:
            # no bead in this step: the rest closes in one, so the step cannot repeat
            n, _max_id, _ = prune_band(
                km,
                server_id,
                device,
                None if from_start and after is None else lo,
                hi,
                tiers,
                after=after,
                close_next=end,
            )
            km.commit()
            return kept + n, True
        after = _last_bead_before(km, server_id, device, end)
        lo = _epoch(after[0])
        _tick()
        if _stop or time.monotonic() > deadline:
            return kept, False


# The archive's gaps, from the two data tables alone: for each bead in [from, to), the gap
# since the previous bead (ties ordered by id), what the bead claims (skipped_points and
# skipped_idsum: the clean rows since the previous bead, credited forward, and their ids'
# sum) and the clean rows the input cache holds in it (count and ids' sum). The rows are read in ONE ordered pass and each goes to the next bead by
# position, not counted per gap: a per-gap count re-reads the device's rows once per gap
# when the planner picks the wrong index (stale statistics: 43.7 s instead of 1 s).
_GAPS_SQL = """
WITH beads AS (
    SELECT fixtime, id, coalesce(skipped_points, 0)::bigint AS claim, skipped_idsum AS idsum
      FROM km_pruned
     WHERE server_id = %(s)s AND deviceid = %(d)s AND fixtime >= %(frm)s AND fixtime < %(to)s
),
ev AS (
    SELECT fixtime, id, 1 AS b FROM beads
    UNION ALL
    SELECT p.fixtime, p.id, 0 FROM {src} p
     WHERE p.server_id = %(s)s AND p.deviceid = %(d)s AND p.is_spike = false
       AND p.fixtime <= %(hi_t)s AND (p.fixtime, p.id) < (%(hi_t)s, %(hi_i)s)
       AND (%(lo_t)s::timestamp IS NULL
            OR (p.fixtime >= %(lo_t)s AND (p.fixtime, p.id) > (%(lo_t)s, %(lo_i)s)))
       AND NOT EXISTS (SELECT 1 FROM beads x WHERE x.fixtime = p.fixtime AND x.id = p.id)
),
g AS (
    SELECT fixtime, id, b, sum(b) OVER (ORDER BY fixtime DESC, id DESC ROWS UNBOUNDED PRECEDING) AS grp
      FROM ev
),
cnt AS (
    SELECT count(*) FILTER (WHERE b = 0) AS n, sum(id) FILTER (WHERE b = 0) AS s,
           max(fixtime) FILTER (WHERE b = 1) AS ef, max(id) FILTER (WHERE b = 1) AS ei
      FROM g GROUP BY grp
),
chain AS (
    SELECT lag(fixtime) OVER w AS sf, lag(id) OVER w AS si, fixtime AS ef, id AS ei, claim, idsum,
           inside
      FROM (SELECT fixtime, id, claim, idsum, true AS inside FROM beads
            UNION ALL
            SELECT %(lo_t)s::timestamp, %(lo_i)s::bigint, 0::bigint, NULL::bigint, false
             WHERE %(lo_t)s::timestamp IS NOT NULL) x
    WINDOW w AS (ORDER BY fixtime, id)
)
SELECT c.sf, c.si, c.ef, c.ei, c.claim, coalesce(n.n, 0), c.idsum, coalesce(n.s, 0)::bigint
  FROM chain c LEFT JOIN cnt n ON n.ef = c.ef AND n.ei = c.ei
 WHERE c.inside
   -- bad_only: just the gaps _check_window acts on, so a sound window hands back no row
   AND (NOT %(bad_only)s OR coalesce(n.n, 0) > c.claim
        OR (n.n > 0 AND (n.n < c.claim OR c.idsum <> n.s)))
 ORDER BY c.ef, c.ei
"""


def archive_gaps(km, server_id, device, frm, to, bad_only=False):
    """[(start key or None, end key, claim, rows, claim idsum or None, rows idsum)] for the
    beads whose fixtime is in [frm, to) (naive UTC datetimes); see _GAPS_SQL. bad_only: only
    those whose rows do not bear out the claim."""
    lo = _last_bead_before(km, server_id, device, (frm, -1))
    with km.cursor() as cur:
        cur.execute(
            "SELECT fixtime, id FROM km_pruned WHERE server_id = %s AND deviceid = %s "
            "AND fixtime >= %s AND fixtime < %s ORDER BY fixtime DESC, id DESC LIMIT 1",
            (server_id, device, frm, to),
        )
        hi = cur.fetchone()
        if hi is None:
            km.commit()
            return []
        # The newest beads lie past the statistics' histogram, so the planner expects ONE bead
        # and ONE row and joins them in nested loops: every row scans every bead (46k x 110k,
        # 15+ min, four workers at once). Hash and merge joins stay linear whatever
        # the estimate (0.3 s). LOCAL: ends with this transaction's commit below.
        cur.execute("SET LOCAL enable_nestloop = off")
        cur.execute(
            _GAPS_SQL.format(src=SRC_TABLE),
            {
                "s": server_id,
                "d": device,
                "frm": frm,
                "to": to,
                "hi_t": hi[0],
                "hi_i": hi[1],
                "lo_t": lo[0] if lo else None,
                "lo_i": lo[1] if lo else None,
                "bad_only": bad_only,
            },
        )
        rows = cur.fetchall()
    km.commit()
    return [
        ((sf, si) if sf is not None else None, (ef, ei), claim, n, cs, ns)
        for sf, si, ef, ei, claim, n, cs, ns in rows
    ]


def _check_window(km, server_id, device, tiers, at, window, deadline):
    """Check and repair the gaps whose closing bead lies in [at, at + window). Returns
    (kept, finished, newest bead epoch)."""
    # start one bead early, so the window's first gap has the gap before it at hand
    prev = _last_bead_before(km, server_id, device, at)
    frm = prev[0] if prev is not None else datetime.fromtimestamp(at, tz=timezone.utc)
    to = datetime.fromtimestamp(at + window, tz=timezone.utc).replace(tzinfo=None)
    frm = frm.replace(tzinfo=None)
    gaps = [list(g) for g in archive_gaps(km, server_id, device, frm, to, bad_only=True)]
    with km.cursor() as cur:
        cur.execute(
            "SELECT EXTRACT(EPOCH FROM max(fixtime)) FROM km_pruned "
            "WHERE server_id = %s AND deviceid = %s",
            (server_id, device),
        )
        newest = cur.fetchone()[0]
    km.commit()
    kept = 0
    # First the old credit: a gap short by what the gap before it holds too much (rows of
    # both present) gets that credit moved, no re-prune needed.
    for prev, cur in zip(gaps, gaps[1:]):
        short, spare = cur[3] - cur[2], prev[2] - prev[3]
        if short > 0 and spare > 0 and prev[3] > 0 and prev[1] == cur[0]:
            moved = min(spare, short)
            _move_credit(km, server_id, device, cur[0], cur[1], moved)
            prev[2] -= moved
            cur[2] += moved
            prev[4] = cur[4] = None
    # Then every gap whose rows are present and do not match its claim is re-pruned: more
    # rows are unarchived ones; fewer (rows still there) is old credit, or a gap the old
    # 14-day deletion cut through, and would keep its rows in the cache for good; as many
    # with another id sum are rows deleted and as many others arrived (late rows into a gap
    # whose rows the cache already dropped). Consecutive such gaps are re-pruned as one span:
    # late rows spread over a drive (a tracker's log uploaded afterwards) touch every gap of
    # it, and one re-prune per gap read the same hours of context again for each.
    spans = []
    for start, end, claim, rows, claim_ids, row_ids in gaps:
        if rows > claim or 0 < rows < claim or (rows > 0 and claim_ids not in (None, row_ids)):
            if spans and spans[-1][1] == start:
                spans[-1][1] = end
            else:
                spans.append([start, end])
    for start, end in spans:
        n, finished = repair_gap(km, server_id, device, tiers, start, end, deadline)
        kept += n
        if not finished:
            return kept, False, newest
    return kept, True, None if newest is None else float(newest)


def _repair_tail(km, server_id, device, tiers, state, now_ts, deadline):
    """Rows after the archive's last bead belong to the live run, but only for a while: a run
    keeps a point at least every keepalive interval, so a clean row more than that (plus the
    holdback) past the last bead and below the commit ceiling was never processed (a front
    that moved past it, rows loaded long after the archive ended). Re-prune from right after
    the last bead up to the ceiling, oldest first. Returns (kept, finished)."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT fixtime, id FROM km_pruned WHERE server_id = %s AND deviceid = %s "
            "ORDER BY fixtime DESC, id DESC LIMIT 1",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    last = (row[0], row[1]) if row else None
    if last is None:
        return 0, True
    despiked = loader_despiked(km, server_id, device)
    if despiked is None:
        return 0, True
    ceiling, _seen, _seen_at = commit_ceiling(despiked, state, now_ts)
    late = _epoch(last[0]) + RobustConfig().keepalive_sec + HORIZON_S
    with km.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM {SRC_TABLE} "
            "WHERE server_id = %s AND deviceid = %s AND is_spike = false "
            "AND fixtime > %s AND fixtime < %s",
            (server_id, device, _ts(late), _ts(ceiling)),
        )
        first = cur.fetchone()[0]
    km.commit()
    if first is None:
        return 0, True
    kept, after, lo = 0, last, _epoch(last[0])
    while lo < ceiling:
        start = max(lo, float(first))
        step_end = _band_end(
            km, server_id, device, start, min(ceiling, start + BACKFILL_DAYS * 86400)
        )
        n, _max_id, _ = prune_band(km, server_id, device, lo, step_end, tiers, after=after)
        km.commit()
        kept += n
        if n:
            after = _last_bead_before(km, server_id, device, step_end)
            lo = _epoch(after[0])
        else:
            lo = step_end
        _tick()
        if _stop or time.monotonic() > deadline:
            return kept, False
    return kept, True


def _verified(km, server_id, device, newest, started):
    """What a completed pass vouches for, for the loader's deletion: every clean row below
    the newest bead it checked (verified_to) that was in the cache when the pass started
    (verified_since) is archived. A row still pending despike then was not counted; it
    pulls verified_since back to before its own arrival."""
    with km.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM min(ingested_at)) FROM {SRC_TABLE} "
            "WHERE server_id = %s AND deviceid = %s AND is_spike IS NULL "
            "AND fixtime < %s",
            (server_id, device, _ts(newest)),
        )
        pending = cur.fetchone()[0]
    km.commit()
    since = started if pending is None else min(started, float(pending) - 1e-6)
    return {"verified_to": newest, "verified_since": since}


def verify_archive(km, server_id, device, tiers, now_ts):
    """Check the archive against the input cache, gap by gap (archive_gaps), and repair
    what it finds. The newest window, where late uploads land, is checked every
    VERIFY_RECENT_S. A full pass walks the device's beads oldest first in
    VERIFY_WINDOW_DAYS steps, resuming where the last slice stopped, and the next pass starts
    VERIFY_EVERY_S after one ended. Every decision comes from the data: rows = claim (count
    and id sum) is archived, rows > claim is re-pruned (a hole, a late upload, history
    loaded again), rows < claim are rows already deleted from the cache, as many rows with
    another id sum are late rows into such a gap and re-pruned. Beads without an id sum
    (written before it existed) are checked by count. Archives written before credit
    ran forward have a span's trailing rows credited to its last bead: a gap short by what
    the gap before it holds too much (rows of both present) gets that credit moved instead
    of a re-prune. Nothing is checked while the loader is still sweeping rows in below the
    archive's newest bead (loader_sweeping_archive): a gap at its sweep front holds only the
    rows loaded so far, and re-pruning it would rewrite the archive from part of its rows.
    Both checks resume where they stopped once the sweep has passed. Returns (kept, more):
    more = a repair was cut short by the time budget."""
    if loader_sweeping_archive(km, server_id, device):
        return 0, False
    _, state = load_state(km, server_id, device)
    deadline = time.monotonic() + GAP_DRAIN_S
    window = VERIFY_WINDOW_DAYS * 86400
    kept = 0
    recent_at = state.get("verify_recent_at")
    if recent_at is None or now_ts - float(recent_at) >= VERIFY_RECENT_S:
        with km.cursor() as cur:
            cur.execute(
                "SELECT EXTRACT(EPOCH FROM max(fixtime)) FROM km_pruned "
                "WHERE server_id = %s AND deviceid = %s",
                (server_id, device),
            )
            newest = cur.fetchone()[0]
        km.commit()
        if newest is None:
            return 0, False  # no archive yet: the incremental run and history load start it
        n, finished, _ = _check_window(
            km, server_id, device, tiers, float(newest) - window, window + 1, deadline
        )
        kept += n
        if not finished:
            return kept, True
        n, finished = _repair_tail(km, server_id, device, tiers, state, now_ts, deadline)
        kept += n
        if not finished:
            return kept, True
        _save_verify(km, server_id, device, {"verify_recent_at": now_ts})
    at = state.get("verify_at")
    if at is None:
        last_pass = state.get("verify_pass_at")
        if last_pass is not None and now_ts - float(last_pass) < VERIFY_EVERY_S:
            return kept, False
        with km.cursor() as cur:
            cur.execute(
                "SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM km_pruned "
                "WHERE server_id = %s AND deviceid = %s",
                (server_id, device),
            )
            row = cur.fetchone()
        km.commit()
        if row is None or row[0] is None:
            return kept, False
        at = float(row[0])
        state["verify_started_at"] = now_ts
        _save_verify(km, server_id, device, {"verify_at": at, "verify_started_at": now_ts})
    at = float(at)
    while not _stop and time.monotonic() < deadline:
        n, finished, newest = _check_window(km, server_id, device, tiers, at, window, deadline)
        kept += n
        if not finished:
            _save_verify(km, server_id, device, {"verify_at": at})
            return kept, True
        at += window
        if newest is None or at > newest:
            done = {"verify_at": None, "verify_pass_at": now_ts}
            started = state.get("verify_started_at")
            if newest is not None and started is not None:
                done.update(_verified(km, server_id, device, newest, float(started)))
            _save_verify(km, server_id, device, done)
            return kept, False
        _save_verify(km, server_id, device, {"verify_at": at})
    return kept, True


def _device_slice(args):
    """Pool worker: one device's incremental slice — own DB connection via
    connect() (never the parent's across spawn), incremental band then the archive
    check (verify_archive). One bad device must never kill the sweep."""
    server_id, device, tiers, now_ts = args
    km = None
    try:
        km = connect()
        kept, front_behind, ceiling = process_device_incremental(
            km, server_id, device, tiers, now_ts
        )
        g, more = verify_archive(km, server_id, device, tiers, now_ts)
        return (server_id, device), kept + g, more, front_behind, None
    except Exception as e:  # noqa: BLE001 — one bad device must not kill the sweep
        try:
            if km is not None:
                km.rollback()
        except Exception:
            pass
        log.error(f"incremental slice failed server={server_id} device={device}: {e!r}")
        return (server_id, device), 0, False, False, "err"
    finally:
        if km is not None:
            km.close()


def run_incremental_slice(km, tiers, now_ts, job_id=None):
    """Continuous pump over the persistent pool: dispatch per-device slices,
    fold results as they land, re-queue devices that still have holes at the
    BACK of the queue (fair — everyone else gets a turn first). No tick
    barrier: in-flight slices persist across calls and the next call collects
    them, so one slow device never stalls the sweep; units already in flight
    are skipped (their result decides what's next). Returns (total, busy)."""
    # Least-recently-served first: the queue is rebuilt every pass, so device_units'
    # raw (server_id, deviceid) order restarts rotation at each pass boundary — with
    # slices outlasting TICK_DRAIN_S, the head of the sort takes every freed slot and
    # tail devices starve until everyone ahead is done. _last_served persists the
    # rotation across passes; never-served units (0.0) go first.
    units = [u for u in device_units(km) if u not in _in_flight and u not in _evicted]
    units.sort(key=lambda u: (_last_served.get(u, 0.0), u))
    ready = deque(units)
    deadline = time.monotonic() + TICK_DRAIN_S
    total = 0
    last_beat = last_cancel = time.monotonic()
    while not _stop and time.monotonic() < deadline and (_in_flight or ready):
        _tick()  # keep /health fresh through a long pump pass
        if job_id is not None and time.monotonic() - last_cancel > 2.0:
            last_cancel = time.monotonic()
            if job_cancelled(km, job_id):
                break
        # evicted tombstones still occupy pool workers — count them, or every eviction
        # over-commits the pool by one and tasks queue inside it with their stall clock
        # already running (evicted before they even start, snowballing while slow)
        while ready and len(_in_flight) + len(_evicted) < PARALLELISM:
            unit = ready.popleft()
            _last_served[unit] = time.monotonic()
            _in_flight[unit] = (
                _get_pool().apply_async(_device_slice, ((unit[0], unit[1], tiers, now_ts),)),
                time.monotonic(),
            )
        folded = 0
        for unit in [u for u, (r, _t) in _in_flight.items() if r.ready()]:
            _u, kept, more, front_behind, err = _in_flight.pop(unit)[0].get()
            total += kept
            # front still below the ceiling or a repair cut short -> back of the queue;
            # an errored device is NOT re-queued this pass (natural one-tick backoff)
            if err is None and (front_behind or more):
                ready.append(unit)
            folded += 1
        now_mono = time.monotonic()
        for unit, (r, t0) in list(_in_flight.items()):
            if now_mono - t0 > SLICE_STALL_S:  # lost worker (see SLICE_STALL_S) — evict
                log.error(f"{unit[0]}/{unit[1]}: slice stalled >{SLICE_STALL_S:.0f}s — evicting")
                _evicted[unit] = (r, now_mono)  # tombstone: block re-dispatch until it lands
                _in_flight.pop(unit)
        _reap_evicted()
        if folded or time.monotonic() - last_beat > 5.0:
            last_beat = time.monotonic()
            with km.cursor() as cur:
                cur.execute(
                    "UPDATE km_workers SET last_seen = now() WHERE name = %s", (WORKER_NAME,)
                )
            km.commit()
        if not folded:
            time.sleep(0.05)
    # never terminate the pool here — in-flight slices continue across ticks
    return total, bool(_in_flight) or bool(ready)


def _drain_in_flight(km):
    """Wait out in-flight incremental slices before a job runs: backfill/rebuild
    spawn their own pool over the SAME devices, and a job's prune_band racing an
    in-flight incremental prune_band on the same device would double-prune a
    band. Bounded — each slice self-bounds via GAP_DRAIN_S + one prune_band."""
    last_beat = time.monotonic()
    # Waits out evicted-but-possibly-running slices too (tombstones self-expire in
    # _reap_evicted): the job's prune_band racing a ZOMBIE slice is exactly the race
    # this drain exists to prevent.
    while (_in_flight or _evicted) and not _stop:
        for unit in [u for u, (r, _t) in _in_flight.items() if r.ready()]:
            _in_flight.pop(unit)[0].get()
        now_mono = time.monotonic()
        for unit, (r, t0) in list(_in_flight.items()):
            if now_mono - t0 > SLICE_STALL_S:  # lost worker — don't block the job forever
                log.error(f"{unit[0]}/{unit[1]}: slice stalled >{SLICE_STALL_S:.0f}s — evicting")
                _evicted[unit] = (r, now_mono)
                _in_flight.pop(unit)
        _reap_evicted()
        _tick()
        if time.monotonic() - last_beat > 5.0:
            last_beat = time.monotonic()
            with km.cursor() as cur:
                cur.execute(
                    "UPDATE km_workers SET last_seen = now() WHERE name = %s", (WORKER_NAME,)
                )
            km.commit()
        if _in_flight or _evicted:
            time.sleep(0.05)


# ── main loop ────────────────────────────────────────────────────────────────


def run_job(km, job, tiers, now_ts):
    """Run one claimed job and write its final status whatever happens: the status starts
    as failed, the run sets it, and the finally writes it through finish_job_safely, on a
    fresh connection if the run lost km. Returns the connection to go on with."""
    job_id, kind, params = job
    log.info(f"Claimed job #{job_id} {kind} {params}")
    status, result = "failed", {"error": "stopped before the job finished"}
    try:
        # jobs pool over the SAME devices — never race an
        # in-flight incremental slice's prune_band
        _drain_in_flight(km)
        if kind == "pruner.backfill":
            status, result = run_backfill(km, job_id, params, tiers, now_ts)
        elif kind == "pruner.reprune":
            # self-heal a loader-recovered span; _drain_in_flight above
            # already cleared any incremental slice racing this device's band
            status, result = run_reprune(km, job_id, params, tiers, now_ts)
        else:  # pruner.run — a manual run means the FULL sweep, not one
            # bounded 20 s pass reported "done" with slices still queued.
            # Loop passes until nothing is behind; bail after 3 zero-
            # progress passes (a persistently erroring device would
            # otherwise spin this loop forever).
            kept, idle_passes = 0, 0
            while not _stop:
                n, busy = run_incremental_slice(km, tiers, now_ts, job_id)
                kept += n
                idle_passes = 0 if n else idle_passes + 1
                if not busy or idle_passes >= 3 or job_cancelled(km, job_id):
                    break
            status, result = "done", {"kept": kept}
    except Exception as e:  # noqa: BLE001 — a bad job must not kill the worker
        status, result = "failed", {"error": repr(e)}
        log.error(f"Job #{job_id} failed: {e!r}")
    finally:
        km = finish_job_safely(km, job_id, status, result)
    log.info(f"Job #{job_id} {status}: {result}")
    return km


def main():
    log.info(
        f"Pruner starting | source={KM_DB}.{SRC_TABLE} knots={SRC_KNOTS} "
        f"lookback={LOOKBACK_S:.0f}s/{LOOKBACK_ROWS} rows"
    )
    start_health_server()
    km = connect_with_retry()
    if km is None:
        return
    bootstrap(km)
    if not wait_for_source_table(km):
        km.close()
        return

    # km_jobs is the webservice's table, absent on a fresh volume: the startup sweep runs in
    # the loop, whose DB-error recovery retries it.
    swept = False
    try:
        while not _stop:
            try:
                if not swept:
                    fail_orphans(km)  # any pruner job left running by an earlier process
                    swept = True
                now_ts = time.time()
                settings = snapshot_settings(km)
                tiers = load_tiers(km)

                job = claim_job(km)
                current_job = job[0] if job else None
                heartbeat(
                    km,
                    {
                        "tick_s": settings["tick_s"],
                        "enabled": settings["enabled"],
                        "current_job": current_job,
                        **_busy(),
                        # a point is kept at least every keepalive_s, holdback_s after the
                        # fix at the earliest; the status panel judges "behind" on the
                        # processed front (holdback_s + 2 ticks), not on the newest kept
                        # point's age, which a parked device lets reach keepalive_s and more
                        "keepalive_s": RobustConfig().keepalive_sec,
                        "holdback_s": HORIZON_S,
                    },
                )

                if job:
                    km = run_job(km, job, tiers, now_ts)
                    continue  # claim next job / tick immediately

                # No job runs between iterations: one of ours still 'running' lost its
                # final write.
                fail_orphans(km, _worker_tag())

                if not settings["enabled"]:
                    time.sleep(settings["tick_s"])
                    continue

                t0 = time.perf_counter()
                kept, busy = run_incremental_slice(km, tiers, now_ts)
                log.info(
                    f"tick: kept {kept} pts in {(time.perf_counter() - t0) * 1000:.0f}ms"
                    f"{' (catching up)' if busy else ''}"
                )
                time.sleep(BUSY_SLEEP_S if busy else settings["tick_s"])

            except psycopg2.Error as e:
                log.error(f"DB error: {e!r} — recovering")
                try:
                    km.rollback()
                except Exception:
                    pass
                if km.closed:
                    km = connect_with_retry()
                time.sleep(DEFAULT_TICK_S)
    finally:
        _shutdown_pool()  # always — a leaked spawn pool would outlive the loop

    log.info("Stopped cleanly")
    if km is not None:
        km.close()


if __name__ == "__main__":
    main()
