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
(pruner.run / pruner.backfill / pruner.rebuild), snapshot km_settings(pruner.*)
+ km_tiers once per run.

Env:
    POSTGRES_HOST / PORT / USER / PASSWORD
    KM_DB                  db holding both km_positions and km_pruned (default kalamaps_db)
    KM_PRUNER_SOURCE_TABLE source table (default km_positions)
    KM_PRUNER_SOURCE_KNOTS '1' = source speed is knots, convert ×1.852 (default 1)
    KM_PRUNER_LOOKBACK_S   backward context window (default 21600 = 6 h)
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
import signal
import threading
import time
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg2
import psycopg2.extras
from pruner_core import Point, RobustConfig, assign_levels, prune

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
LOOKBACK_S = float(os.environ.get("KM_PRUNER_LOOKBACK_S", 21600))
INITIAL_S = float(os.environ.get("KM_PRUNER_INITIAL_S", 86400))
BACKFILL_DAYS = float(os.environ.get("KM_PRUNER_BACKFILL_DAYS", 14))
# prune_gaps drains many gap-bands per O(clean) scan (a big device's cold catch-up was one
# band per scan per tick — a slow crawl). GAP_DRAIN_S bounds per-device prune
# time per tick; GAP_SCAN_LIMIT caps the scan's band list.
GAP_DRAIN_S = float(os.environ.get("KM_PRUNER_GAP_DRAIN_S", 20))
GAP_SCAN_LIMIT = int(os.environ.get("KM_PRUNER_GAP_SCAN_LIMIT", 2000))
# Hole-test granularity for the delta gap scan. The 0.9 reconciliation tolerance over a
# whole BACKFILL_DAYS band cannot see a concentrated hole (a backfilled late-upload burst
# is a small fraction of a 14-day band's clean rows); over a sub-band the same hole is a
# large fraction. Detection only — re-pruning stays band-sized.
GAP_SUBBAND_S = float(os.environ.get("KM_PRUNER_GAP_SUBBAND_S", 3 * 3600))
# Effective sub-band width: snapped so it divides the band exactly. The delta scan maps a
# flagged sub-band to its parent band via floor(sb*sub/band)*band; a non-dividing width
# puts some sub-bands astride a band boundary, so the hole's rows can lie in the NEXT band
# while the mapping repairs the previous one — the flag then never clears. (Default
# 3 h divides 14 d exactly; this guards the env-overridden case.)
GAP_SUBBAND_EFF_S = (BACKFILL_DAYS * 86400) / max(1, round(BACKFILL_DAYS * 86400 / GAP_SUBBAND_S))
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
# devices are independent → backfill/rebuild fan out one process per device.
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
# prune_gaps change-gate, PARENT-owned: (server,device) -> (last despiked_id scanned,
# was-hole-free). Skip the O(clean) gap scan when the loader hasn't despiked more AND the
# last scan was clean. Pool workers are separate processes — a per-worker gate would
# fragment across workers and re-run the scan ~PARALLELISM times per device — so the gate
# travels in the task args and the returned tuple is stored back here. In-memory only —
# a restart just re-scans once, harmless.
_gap_seen = {}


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


def connect():
    c = psycopg2.connect(host=PGHOST, port=PGPORT, user=PGUSER, password=PGPASS, dbname=KM_DB)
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


def bootstrap(km):
    with open(SCHEMA_FILE) as f:
        km.cursor().execute(f.read())
    km.commit()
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
    log.info("Bootstrap complete")


def load_tiers(km):
    with km.cursor() as cur:
        cur.execute("SELECT log2_m, distance_m, time_min FROM km_tiers ORDER BY log2_m DESC")
        return [
            {"log2_m": r[0], "distance_m": float(r[1]), "time_min": float(r[2])}
            for r in cur.fetchall()
        ]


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
        return [(r[0], r[1]) for r in cur.fetchall()]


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


def save_gap_scanned_id(km, server_id, device, scanned_id, since_id):
    """Persist the highest despiked_id the gap scan has examined and found covered, into
    km_pruner_state.state->'gap_scanned_id'. The next scan only re-checks bands touched by
    rows with a NEWER id — which is how a backfilled row (a NEW id at an OLD fixtime) is
    caught: its id is above this, so its band is re-verified. UPDATE only (no row yet =>
    nothing pruned => the first scan runs unscoped, cheap on a tiny history).

    Compare-and-set on `since_id` (the cursor value THIS pass loaded, as text): advance only
    if the stored cursor still equals it. An operator reset (state->gap_scanned_id changed by
    hand) or a concurrent pass that already moved it invalidates this write instead of silently
    clobbering it back — same self-DOS theme as the futile guard: a stale writer must never
    undo a reset back to the frozen cursor. A skipped write is harmless: the next pass reloads
    and recomputes. since_id None = the seed case (no key yet): the predicate is "key still
    absent", so the seed only lands while nothing else has claimed the cursor."""
    if since_id is None:
        predicate = "state->>'gap_scanned_id' IS NULL"
        params = (int(scanned_id), server_id, device)
    else:
        predicate = "coalesce(state->>'gap_scanned_id', '') = %s"
        params = (int(scanned_id), server_id, device, str(since_id))
    with km.cursor() as cur:
        cur.execute(
            f"""UPDATE km_pruner_state
                  SET state = jsonb_set(coalesce(state, '{{}}'::jsonb),
                                        '{{gap_scanned_id}}', to_jsonb(%s::bigint), true)
                WHERE server_id = %s AND deviceid = %s AND {predicate}""",
            params,
        )
    km.commit()


def save_gap_futile(km, server_id, device, memo, since_id):
    """Persist the gap_futile memo (str(band_start) -> despiked_id at the futile attempt) into
    km_pruner_state.state->'gap_futile'. Mirrors save_gap_scanned_id's jsonb_set style and its
    compare-and-set on `since_id` so the memo and the cursor move under the same guard: a pass
    whose cursor was reset/moved out from under it must not stamp a stale memo either. The whole
    object is REWRITTEN each pass from live scan info (see next_futile_memo), so it stays bounded
    to currently-parked bands and never accretes stale entries. since_id None seeds like the
    cursor (key-absent predicate)."""
    if since_id is None:
        predicate = "state->>'gap_scanned_id' IS NULL"
        params = (json.dumps(memo), server_id, device)
    else:
        predicate = "coalesce(state->>'gap_scanned_id', '') = %s"
        params = (json.dumps(memo), server_id, device, str(since_id))
    with km.cursor() as cur:
        cur.execute(
            f"""UPDATE km_pruner_state
                  SET state = jsonb_set(coalesce(state, '{{}}'::jsonb),
                                        '{{gap_futile}}', %s::jsonb, true)
                WHERE server_id = %s AND deviceid = %s AND {predicate}""",
            params,
        )
    km.commit()


def _band_fingerprint(km, server_id, device, start_epoch, end_epoch):
    """Cheap content signature of a band's pruned rows over the EXACT span prune_band rewrites
    ([lo-HORIZON_S, hi), its delete-and-replace range). (count, sum(id), sum(skipped_points))
    is a collision-safe-enough triple for the only question we ask: did this band's km_pruned
    output actually move? id is a stable per-row identity (km_pruned.id == source id, preserved
    across a faithful re-prune) and skipped_points is exactly what a re-prune would redistribute.
    Incident: without this check a false hole re-pruned ~69k keeps to
    byte-identical output every pass — 30 passes, ~2M keep-writes, zero net change."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT count(*), coalesce(sum(id), 0), coalesce(sum(skipped_points), 0) "
            "FROM km_pruned WHERE server_id = %s AND deviceid = %s "
            "AND fixtime >= to_timestamp(%s) AND fixtime < to_timestamp(%s)",
            (server_id, device, start_epoch, end_epoch),
        )
        row = cur.fetchone()
    km.commit()
    return tuple(row)


def next_futile_memo(prev_memo, flagged, futile_now, did):
    """Rebuild the gap_futile memo from THIS pass's live scan and decide whether the pass is
    all-parked. Pure (no DB): all the futile-guard bookkeeping lives here so it can be
    decision-table tested; prune_gaps only feeds it the scan/fingerprint facts.

    A flagged band is futile-at-did this pass iff it was proven futile NOW (attempted, its
    pruned fingerprint did not move => in `futile_now`) OR it was carried futile at THIS same
    did (prev_memo[band] == did) and is STILL flagged — the repair loop skips those without
    re-pruning. Carry-forward is did-gated on purpose: at a NEW did (new rows despiked, which
    the id-scoped delta scan guarantees when a band is touched) an old entry no longer matches,
    so the band gets exactly ONE fresh attempt and only re-parks if it proves futile again.
    Everything else drops out — bands that repaired-with-change, and bands that stopped flagging
    — so the memo is bounded to currently-parked bands.

    Returns (memo, all_parked). all_parked is True only when `flagged` is non-empty and EVERY
    flagged band is futile-at-did: then no re-prune can change anything until new rows raise did,
    so the pass is as covered as a hole-free one and the cursor may advance (breaking the
    self-DOS class). Any non-futile flagged band (a real hole still draining, or one owed a
    fresh attempt) => False => re-dispatch, exactly as before. Empty flagged => False (the
    no-gaps path owns that advance)."""
    flagged = set(flagged)
    memo = {}
    for band in flagged:
        if band in futile_now or prev_memo.get(band) == did:
            memo[band] = did
    all_parked = bool(flagged) and len(memo) == len(flagged)
    return memo, all_parked


# Verbatim source columns we copy 1:1 into km_pruned. longitude/latitude feed
# the algorithm AND build km_pruned.geom at the kept-row insert; speed feeds the
# algorithm only.
_FETCH_COLS = (
    "id, EXTRACT(EPOCH FROM fixtime) AS epoch, lon AS longitude, lat AS latitude, "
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
    with km.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def _point(r):
    # algorithm needs km/h; speed is the only converted value, and only here
    return Point(
        r[0],
        float(r[1]),
        float(r[2]),
        float(r[3]),
        (r[5] or 0.0) * SPEED_FACTOR,
        float(r[8] or 0.0),
    )


def forward_credit(keys, bead_keys):
    """skipped_points per committed bead: the clean rows since the previous bead, counted
    FORWARD. `keys` are the span's own source rows as (fixtime, id) in order, `bead_keys`
    the committed beads among them. Rows after the last bead are NOT credited here: they
    belong to the next bead, wherever it lands (a later run, or close_next). So for any two
    consecutive beads, the later one claims exactly the clean rows between them, which is
    what archive_gaps checks without any tolerance. Returns ({bead_key: credit}, trailing)."""
    rep, run = {}, 0
    for k in keys:
        if k in bead_keys:
            rep[k], run = run, 0
        else:
            run += 1
    return rep, run


def _epoch(fixtime):
    """Epoch of a stored fixtime (naive UTC, like the column)."""
    return fixtime.replace(tzinfo=timezone.utc).timestamp()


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
                "AND fixtime < to_timestamp(%s) ORDER BY fixtime DESC, id DESC LIMIT 1",
                (server_id, device, before),
            )
        row = cur.fetchone()
    km.commit()
    return (row[0], row[1]) if row else None


def prune_band(
    km, server_id, device, commit_start, commit_end, tiers, after=None, close_next=False
):
    """Reprocess [commit_start-LOOKBACK, commit_end+HORIZON) for context, commit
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
    fetch_start = None if commit_start is None else commit_start - LOOKBACK_S
    src_rows = _fetch_rows(km, server_id, device, fetch_start, commit_end + HORIZON_S)

    lo = commit_start if commit_start is not None else float("-inf")

    def in_span(r):
        if r[1] >= commit_end:
            return False
        return (r[4], r[0]) > after if after is not None else r[1] >= lo

    commit = []
    if len(src_rows) >= 2:
        raw = {r[0]: r for r in src_rows}  # id -> verbatim source row
        kept = prune([_point(r) for r in src_rows], RobustConfig())
        levels = assign_levels(kept, tiers)
        commit = [k for k in kept if in_span(raw[k.p.id])]
    span_keys = [(r[4], r[0]) for r in src_rows if in_span(r)]
    rep, _trailing = forward_credit(span_keys, {(raw[k.p.id][4], k.p.id) for k in commit})

    # 1:1 copy: every value comes straight from the source row; the pruner only appends
    # server_id + the two LOD tags + skipped_points. r = (id, epoch, lon, lat, fixtime,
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
                rep.get((r[4], r[0]), 0),
            )
        )

    with km.cursor() as cur:
        if after is not None:
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND (fixtime, id) > (%s, %s) AND fixtime < to_timestamp(%s)",
                (server_id, device, after[0], after[1], commit_end),
            )
        elif commit_start is None:
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND fixtime < to_timestamp(%s)",
                (server_id, device, commit_end),
            )
        else:
            cur.execute(
                "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
                "AND fixtime >= to_timestamp(%s) AND fixtime < to_timestamp(%s)",
                (server_id, device, commit_start, commit_end),
            )
        if rows:
            psycopg2.extras.execute_values(
                cur,
                "INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, course, "
                "altitude, accuracy, attributes, d_log2, t_log2, skipped_points) VALUES %s",
                rows,
                template="(%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s, %s, %s, %s, %s, %s, %s)",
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
                start_sql, start_args = "p.fixtime >= to_timestamp(%s)", [commit_start]
            else:
                start_sql, start_args = "true", []
            if isinstance(close_next, tuple):
                next_sql, next_args = "(fixtime, id) = (%s, %s)", [close_next[0], close_next[1]]
            else:
                next_sql, next_args = "fixtime >= to_timestamp(%s)", [commit_end]
            cur.execute(
                f"""UPDATE km_pruned n SET skipped_points = (
                       SELECT count(*) FROM {SRC_TABLE} p
                       WHERE p.server_id = n.server_id AND p.deviceid = n.deviceid
                         AND p.is_spike = false AND {start_sql}
                         AND (p.fixtime, p.id) < (n.fixtime, n.id))
                    WHERE (n.server_id, n.deviceid, n.id) = (
                       SELECT server_id, deviceid, id FROM km_pruned
                       WHERE server_id = %s AND deviceid = %s AND {next_sql}
                       ORDER BY fixtime, id LIMIT 1)""",
                (*start_args, server_id, device, *next_args),
            )
    max_id = max((k.p.id for k in commit), default=None)
    return len(commit), max_id, commit_end


def save_state(km, server_id, device, max_id, last_fixtime, extra):
    # last_fixtime is GREATEST-merged so out-of-order chunk commits (newest-first
    # backfill, parallel devices) never regress the incremental resume cursor —
    # it always ends at the newest fix processed. Other state fields take the
    # latest write. GREATEST ignores NULLs, so a first-ever insert is fine.
    state = {"last_fixtime": last_fixtime, **extra}
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_pruner_state (server_id, deviceid, last_processed_id, state, updated_at)
               VALUES (%s, %s, %s, %s, now())
               ON CONFLICT (server_id, deviceid) DO UPDATE
               SET last_processed_id = GREATEST(km_pruner_state.last_processed_id, EXCLUDED.last_processed_id),
                   state = jsonb_set(
                       EXCLUDED.state, '{last_fixtime}',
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
    advances and releases to despiked once it has been static for IDLE_S (the stream ended,
    its tail is final). Returns (ceiling, seen, seen_at): process_device_incremental persists
    seen/seen_at as the idle clock, run_reprune uses only the ceiling to bound its span."""
    prev_seen, prev_seen_at = state.get("despiked_seen"), state.get("despiked_seen_at")
    if prev_seen is None or despiked > prev_seen:
        seen, seen_at = despiked, now_ts
    else:
        seen, seen_at = prev_seen, prev_seen_at if prev_seen_at is not None else now_ts
    data_cap = despiked if now_ts - seen_at >= IDLE_S else despiked - HORIZON_S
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
    band_end_cap = min(ceiling, commit_start + BACKFILL_DAYS * 86400)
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


def claim_job(km):
    with km.cursor() as cur:
        cur.execute(
            """UPDATE km_jobs SET status='running', worker=%s, started_at=now()
               WHERE id = (SELECT id FROM km_jobs
                           WHERE kind = ANY(%s) AND status='queued'
                           ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id, kind, params""",
            (
                f"{WORKER_NAME}@{os.uname().nodename}",
                ["pruner.run", "pruner.backfill", "pruner.rebuild", "pruner.reprune"],
            ),
        )
        row = cur.fetchone()
    km.commit()
    return row  # (id, kind, params) or None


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


def job_progress(km, job_id, progress):
    # one write per chunk: advance job progress AND refresh the worker heartbeat,
    # so liveness tracks the chunk cadence (~30 s) during a multi-hour job rather
    # than going stale until the job ends (the main-loop heartbeat is per tick).
    with km.cursor() as cur:
        cur.execute("UPDATE km_jobs SET progress=%s WHERE id=%s", (json.dumps(progress), job_id))
        cur.execute("UPDATE km_workers SET last_seen=now() WHERE name=%s", (WORKER_NAME,))
    km.commit()


def earliest_fixtime(km):
    with km.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM {SRC_TABLE} WHERE is_spike = false"
        )
        row = cur.fetchone()
    return float(row[0]) if row and row[0] is not None else None


def _device_backfill(args):
    """Pool worker: one device, NEWEST-first chunks, own DB connections (never
    share the parent's across a fork). Newest-first so the recent data a user
    watches fills first. Refreshes the shared worker heartbeat + checks cancel
    every chunk."""
    server_id, device, from_ts, horizon, chunk, tiers, job_id, now_ts = args
    km = connect()
    kept = 0
    try:
        hi = horizon
        while hi > from_ts:
            with km.cursor() as cur:
                cur.execute("SELECT status FROM km_jobs WHERE id = %s", (job_id,))
                row = cur.fetchone()
            km.commit()
            if not row or row[0] == "cancel_requested":
                break
            lo = max(hi - chunk, from_ts)
            # Newest-first: the chunk above began at `hi`, so every row from here to its
            # first bead is processed once this chunk is; close_next credits them to it.
            n, max_id, _end = prune_band(km, server_id, device, lo, hi, tiers, close_next=True)
            km.commit()
            # GREATEST-merged cursor → the newest chunk (first) sets resume=horizon
            save_state(km, server_id, device, max_id, hi, {"last_run": now_ts, "backfill": True})
            with km.cursor() as cur:
                cur.execute(
                    "UPDATE km_workers SET last_seen = now() WHERE name = %s", (WORKER_NAME,)
                )
            km.commit()
            kept += n
            hi = lo
    finally:
        km.close()
    return (server_id, device), kept


def run_backfill(km, job_id, params, tiers, now_ts):
    """Parallel by device (devices are independent): a pool of PARALLELISM
    processes, each owning one device end-to-end, newest-first. All cores fill
    different devices' recent data at once instead of one device at a time on one
    core. Each worker self-checks cancel + refreshes the heartbeat per chunk;
    the parent aggregates as devices complete and terminates the pool on cancel."""
    horizon = now_ts - HORIZON_S
    units = device_units(km)
    want = set(params.get("device_ids") or [])
    if want:
        units = [(s, d) for (s, d) in units if d in want]
    from_ts = params.get("from_fixtime")
    if from_ts is None:
        from_ts = earliest_fixtime(km)  # concrete start so we can window
    if from_ts is None or not units:
        return "done", {"kept": 0, "devices": 0}
    chunk = BACKFILL_DAYS * 86400
    n_proc = max(1, min(PARALLELISM, len(units)))
    tasks = [(s, d, from_ts, horizon, chunk, tiers, job_id, now_ts) for (s, d) in units]
    log.info(f"backfill: {len(units)} units over {n_proc} procs, newest-first from {from_ts:.0f}")

    total_kept = 0
    done = 0
    # spawn (not fork): a fresh interpreter per worker, so no inherited libpq
    # connections to corrupt — each worker opens its own in _device_backfill.
    # _worker_init so terminate() on cancel can actually kill workers.
    with mp.get_context("spawn").Pool(n_proc, initializer=_worker_init) as pool:
        for unit, kept in pool.imap_unordered(_device_backfill, tasks):
            total_kept += kept
            done += 1
            job_progress(
                km,
                job_id,
                {"devices_done": done, "of": len(units), "kept": total_kept, "last_device": unit},
            )
            _tick()
            if _stop or job_cancelled(km, job_id):
                pool.terminate()
                return "cancelled", {"kept": total_kept, "devices_done": done}
    return "done", {"kept": total_kept, "devices": len(units)}


def run_rebuild(km, job_id, params, tiers, now_ts):
    """Wipe + re-backfill. from_fixtime in params bounds the rebuild window
    (e.g. last 2 years); absent = full history. The wipe is always total, so
    the result contains exactly the rebuilt window."""
    units = device_units(km)
    want = set(params.get("device_ids") or [])
    if want:
        units = [(s, d) for (s, d) in units if d in want]
    for s, d in units:
        with km.cursor() as cur:
            cur.execute("DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s", (s, d))
            cur.execute(
                "DELETE FROM km_pruner_state WHERE server_id = %s AND deviceid = %s", (s, d)
            )
        km.commit()
    return run_backfill(km, job_id, params, tiers, now_ts)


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


def _advance_gap_cursor(km, server_id, device, did, scan_cap, since):
    """Covered-pass id-cursor advance, shared by the hole-free path AND the all-futile
    (parked) path — a parked pass advances for the SAME structural reason a hole-free one
    does: nothing more can be accomplished at this despiked_id. Both advancing is what breaks
    the self-DOS class (an earlier incident): a false hole can no longer hold the
    cursor open and re-run the identical scan against identical inputs forever.

    The scan only sees is_spike=false, so a burst's ids still pending despike — or not yet
    upserted by a running late_recovery job — would slide under the cursor and their sub-bands
    would never be hole-tested. Hold the advance while such a job is in flight, else stop just
    below the oldest pending id at/under the cap (cheap via the pending partial index);
    returning not-hole-free keeps the pump re-dispatching until the burst resolves. Returns the
    (did, hole_free) seen tuple the caller propagates."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT 1 FROM km_jobs WHERE kind='loader.fetch' AND status IN ('queued','running')"
            " AND params->>'late_recovery' = 'true'"
            " AND params->'device_ids' @> to_jsonb(%s::bigint)"
            " AND coalesce(params->>'server_id', %s) = %s LIMIT 1",
            (device, server_id, server_id),
        )
        recovering = cur.fetchone() is not None
        pending_min = None
        if not recovering:
            cur.execute(
                "SELECT min(id) FROM km_positions WHERE server_id=%s AND deviceid=%s"
                " AND is_spike IS NULL AND fixtime <= to_timestamp(%s)",
                (server_id, device, scan_cap),
            )
            r = cur.fetchone()
            pending_min = r[0] if r else None
    km.commit()
    if recovering:
        return (did, False)
    if pending_min is not None:
        save_gap_scanned_id(km, server_id, device, min(did, pending_min - 1), since)
        return (did, False)
    save_gap_scanned_id(km, server_id, device, did, since)
    return (did, True)  # covered: gate further scans


def run_reprune(km, job_id, params, tiers, now_ts):
    """pruner.reprune {server_id, device_id, from, to} (from/to are epochs): an
    UNCONDITIONAL delete-and-replace of the archive over a span the loader recovered — a
    late-upload burst it job-inserted into km_positions (loader.queue_reprune). No tolerance
    decision: the delta gap scan has a detection FLOOR (a concentrated hole below the 0.9
    reconstruction tolerance over its sub-band is invisible — one tracker), but
    recovery does not need detection, the loader KNOWS the span. Bounds mirror prune_gaps'
    repair cap — never prune past the despiked frontier or the commit ceiling (past
    `despiked` there is zero clean context and the band re-creates the very mid-onset stub
    this heals), and start HORIZON_S below `from` (the burst's onset stub sits just before
    it, exactly like prune_gaps' `lo - HORIZON_S`). No save_state: like prune_gaps' repairs
    this is historical and must not fast-forward the incremental front. Returns
    (status, {kept})."""
    server_id, device = params["server_id"], params["device_id"]
    frm_ts, to_ts = float(params["from"]), float(params["to"])
    despiked = loader_despiked(km, server_id, device)
    if despiked is None:
        return "done", {"kept": 0}  # nothing despiked yet — no clean rows to archive
    _, state = load_state(km, server_id, device)
    ceiling, _seen, _seen_at = commit_ceiling(despiked, state, now_ts)
    lo = frm_ts - HORIZON_S
    hi = min(to_ts, despiked, ceiling)  # the cap prune_gaps applies to its repair band
    if hi <= lo:
        return "done", {"kept": 0}  # span sits entirely above the cap (a recent burst top)
    n, _max_id, _end = prune_band(km, server_id, device, lo, hi, tiers)
    km.commit()
    return "done", {"kept": n}


def prune_gaps(km, server_id, device, tiers, now_ts, seen, ceiling=None):
    """Re-prune the prune-bands below the despiked frontier where km_pruned under-reconstructs
    clean km_positions. Each kept bead carries skipped_points (the EXACT fixes it represents,
    computed per band in prune_band), so a fully-pruned band reconstructs sum(skipped+1) ==
    its clean count, a thinned dwell reconstructs exactly (no thrash), and a hole reconstructs
    to ~0. THIS is the windowed->full / device-30 fix: a re-fetched-but-unpruned band has clean
    rows and ~0 reconstruction, so it is detected and re-pruned, oldest-first, until covered.
    Replaces prune_backfill_step, which marched its cursor up and declared 'done' over a
    re-filled range (the 4% bug). Change-gated on despiked_id via `seen`
    ((last despiked_id, was-hole-free)) — passed in and returned, not module state: the
    PARENT owns _gap_seen and this may run in a pool worker. Returns (kept, new_seen).
    ONE scan drains ALL detected bands up to GAP_DRAIN_S (a cold catch-up was one band per
    O(clean) scan per tick — the slow crawl); GAP_DRAIN_S bounds one dispatch,
    the pump re-dispatches while holes remain."""
    despiked = loader_despiked(km, server_id, device)
    if despiked is None:
        return 0, seen
    # Re-prune bands stop at the incremental commit ceiling (data-holdback + idle
    # escape, computed by process_device_incremental): a re-prune whose hi lands ON
    # `despiked` has zero future context past its edge and re-creates the very stub
    # this function exists to heal. Above the ceiling is the incremental's territory.
    cap = despiked if ceiling is None else min(despiked, ceiling)
    with km.cursor() as cur:
        cur.execute(
            "SELECT despiked_id FROM km_loader_state WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    did = row[0] if row and row[0] is not None else 0
    if seen is not None and seen[0] == did and seen[1]:
        return 0, seen  # nothing newly despiked and the last scan was hole-free

    # Cap the hole scan at the last EMITTED point: clean rows above it are the state
    # machine's held-open tail (never flushed once a device's data ends), which a
    # re-prune can NEVER materialize — uncapped, the scan re-detected that "hole"
    # every pass, re-pruned the band to no effect, and re-queued the device forever
    # (perpetual "(catching up)": two devices, 2-4 tail rows each). Above the last
    # emitted point is the incremental front's territory; below it, detection is
    # unchanged. A device with no pruned rows yet keeps the full despiked range
    # (bootstrap: everything is legitimately a hole).
    with km.cursor() as cur:
        cur.execute(
            "SELECT EXTRACT(EPOCH FROM max(fixtime)) FROM km_pruned "
            "WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        r = cur.fetchone()
    km.commit()
    scan_cap = min(despiked, float(r[0])) if r and r[0] is not None else despiked

    band = BACKFILL_DAYS * 86400

    # Scope the scan by the ID axis, not fixtime. The old scan re-bucketed the device's
    # ENTIRE history on a computed floor(epoch) every dispatch (a full parallel seq-scan no
    # index can serve) — and since despiked_id advances continuously for a live device the
    # `seen` gate above never fired, so it ran every time to re-confirm years-old bands are
    # still hole-free. Stacked across the pool that was the ~9-core CPU spike.
    #
    # Instead: only the rows the loader added since the last covered scan (id > gap_scanned_id)
    # can have changed a band, so bucket ONLY those by fixtime to get the touched bands, then
    # re-check just those. This is the correct axis for the one case that matters — a
    # backfilled row is a NEW id at an OLD fixtime, so it lands above gap_scanned_id and its
    # old band is re-verified; a fixtime watermark would skip it. O(new rows), index-served.
    _, gstate = load_state(km, server_id, device)
    since_id = gstate.get("gap_scanned_id")
    # Bands already proven futile at THIS despiked_id (str(band_start) -> did-at-attempt). The
    # repair loop skips these and the pass may still advance (see next_futile_memo); loaded here
    # so a false hole re-prunes at most ONCE per (band, despiked-frontier) pair.
    gap_futile = gstate.get("gap_futile") or {}
    if since_id is None:
        # First sight of this device (deploy / new device). SEED the cursor at the current
        # frontier WITHOUT a full-history scan and trust the coverage the pruner has been
        # maintaining up to now — a bootstrap scan of every device at once is a deploy-time
        # CPU spike, and the delta path below catches every NEW backfill (a new id) from here.
        # An operator who wants a full re-verify sets state->gap_scanned_id = 0 (=> the GROUP
        # BY branch runs once, then the cursor advances back to the frontier).
        save_gap_scanned_id(km, server_id, device, did, since_id)
        return 0, (did, True)
    if did <= since_id:
        return 0, (did, True)  # no new ids despiked => no band can have changed
    since = int(since_id)

    args = {
        "band": band,
        "sub": GAP_SUBBAND_EFF_S,
        "sid": server_id,
        "dev": device,
        "since": since,
        "did": did,
        "cap": scan_cap,
        "keep": RobustConfig().keepalive_sec,
        "lim": GAP_SCAN_LIMIT,
    }
    if since == 0:
        # Bootstrap (first scan ever for this device, or one still draining): every band is
        # in play, so one GROUP BY over the whole history is far cheaper than the delta form
        # below (which would nest a per-band index join over hundreds of bands). One-time per
        # device — once it comes back clean the id cursor advances and the delta form takes
        # over. Same query the detector always used.
        sql = """WITH clean AS (
                   SELECT floor(EXTRACT(EPOCH FROM fixtime) / %(band)s) AS b, count(*) AS c
                   FROM km_positions
                   WHERE server_id=%(sid)s AND deviceid=%(dev)s AND is_spike=false
                     AND fixtime <= to_timestamp(%(cap)s)
                   GROUP BY 1),
                 pruned AS (
                   SELECT floor(EXTRACT(EPOCH FROM fixtime) / %(band)s) AS b,
                          sum(coalesce(skipped_points,0)) + count(*) AS recon
                   FROM km_pruned WHERE server_id=%(sid)s AND deviceid=%(dev)s GROUP BY 1)
                 SELECT clean.b * %(band)s
                 FROM clean LEFT JOIN pruned USING (b)
                 WHERE coalesce(pruned.recon, 0) < clean.c * 0.9
                 ORDER BY clean.b LIMIT %(lim)s"""
    else:
        # Delta: only the rows added since the cursor (id > since) can have changed a band, so
        # bucket ONLY those to get the touched spans (small), then re-check just those with a
        # per-span index join. O(new rows), not O(history) — this is the steady-state path.
        #
        # The hole test runs at SUB-band granularity (GAP_SUBBAND_S), not band: the 0.9
        # reconciliation tolerance over a full BACKFILL_DAYS band swallows a concentrated
        # hole (a late-upload burst backfilled ~2k rows into a band with far more clean
        # rows — and the band still "reconstructed"). A sub-band
        # sees the same hole as a large fraction of ITS clean count. Re-pruning stays at
        # band granularity (the flagged sub-band maps to its parent band start) so the
        # repair path below is unchanged. The since==0 bootstrap branch stays band-coarse:
        # it sweeps ALL history once, and sub-banding it would explode the group count.
        #
        # The pruned CTE reads one keepalive interval PAST each sub-band's edge. Dwell
        # beads quantize at keepalive_sec (3840 s), and each bead's skipped_points covers
        # the rows since the PREVIOUS bead — so a sub-band's tail rows are credited to the
        # first bead ABOVE it. By phase, a 3 h sub-band interior to a steady dwell holds 2
        # or 3 beads; in the 2-bead phase the in-band recon is ~2*3840/10800 = 0.71 < 0.9,
        # a false hole whose band re-prunes to IDENTICAL beads — the flag never cleared,
        # freezing the gap cursor in a perpetual re-prune loop. Counting the tail bead
        # credits those rows to this sub-band; the over-credit (that bead also represents
        # rows past the edge) only ever suppresses a borderline flag — detection tolerance,
        # not repair, so nothing is mis-pruned.
        sql = """WITH touched AS (
                   SELECT DISTINCT floor(EXTRACT(EPOCH FROM fixtime) / %(sub)s)::bigint AS sb
                   FROM km_positions
                   WHERE server_id=%(sid)s AND deviceid=%(dev)s AND is_spike=false
                     AND id > %(since)s AND id <= %(did)s
                     AND fixtime <= to_timestamp(%(cap)s)),
                 clean AS (
                   SELECT t.sb, count(*) AS c
                   FROM touched t
                   JOIN km_positions p
                     ON p.server_id=%(sid)s AND p.deviceid=%(dev)s AND p.is_spike=false
                    AND p.fixtime >= to_timestamp(t.sb * %(sub)s)
                    AND p.fixtime <  to_timestamp((t.sb + 1) * %(sub)s)
                    AND p.fixtime <= to_timestamp(%(cap)s)
                   GROUP BY t.sb),
                 pruned AS (
                   SELECT t.sb, sum(coalesce(pr.skipped_points,0)) + count(*) AS recon
                   FROM touched t
                   JOIN km_pruned pr
                     ON pr.server_id=%(sid)s AND pr.deviceid=%(dev)s
                    AND pr.fixtime >= to_timestamp(t.sb * %(sub)s)
                    AND pr.fixtime <  to_timestamp((t.sb + 1) * %(sub)s + %(keep)s)
                   GROUP BY t.sb)
                 SELECT DISTINCT floor(clean.sb * %(sub)s / %(band)s) * %(band)s
                 FROM clean LEFT JOIN pruned USING (sb)
                 WHERE coalesce(pruned.recon, 0) < clean.c * 0.9
                 ORDER BY 1 LIMIT %(lim)s"""

    with km.cursor() as cur:
        cur.execute(sql, args)
        gaps = [float(x[0]) for x in cur.fetchall()]
    km.commit()
    if not gaps:
        # Every band touched since `since` reconstructs — advance the id cursor so those rows
        # are never re-examined (did unchanged for a dormant device => same as before). Nothing
        # is flagged, so any parked bands have resolved: drop the whole memo, or a stale entry
        # could suppress a future REAL hole that lands on the same band start.
        if gap_futile:
            save_gap_futile(km, server_id, device, {}, since)
        return 0, _advance_gap_cursor(km, server_id, device, did, scan_cap, since)
    deadline = time.monotonic() + GAP_DRAIN_S
    total = 0
    futile_now = set()  # bands attempted THIS pass whose pruned fingerprint did not move
    attempted_all = True  # cleared if the drain deadline / _stop cut the loop short
    for lo in gaps:
        if _stop or time.monotonic() > deadline:
            attempted_all = False
            break
        hi = min(lo + band, cap)
        if hi <= lo:
            continue
        key = str(int(lo))
        # Futile guard: a band already proven futile at THIS
        # despiked_id cannot change. The delta scan is id-scoped, so did unchanged means no new
        # row touched the band, means a re-prune rewrites the IDENTICAL beads to the IDENTICAL
        # fingerprint. Skipping it is what makes the self-DOS structurally impossible: the old
        # loop re-pruned ~69k keeps to identical output, 30 passes, ~2M writes, zero net change,
        # because "gaps remain" blocked the cursor and the identical scan re-ran forever. did
        # grows the instant new rows arrive, the memo mismatches, and the band gets one fresh try.
        if gap_futile.get(key) == did:
            continue
        # Start HORIZON_S below the detected band: rows that arrived late get NEW ids
        # and map the rescan to THEIR fixtime band, but the stub they should heal sits
        # in the ~HORIZON_S just BEFORE them (the onset committed without context).
        # One extra 300 s window per re-prune, still id-scoped. Fingerprint the exact
        # rewrite span before/after: identical output => the repair was futile.
        before = _band_fingerprint(km, server_id, device, lo - HORIZON_S, hi)
        n, _max_id, _end = prune_band(km, server_id, device, lo - HORIZON_S, hi, tiers)
        km.commit()
        after = _band_fingerprint(km, server_id, device, lo - HORIZON_S, hi)
        total += n
        if after == before:
            # Byte-identical rewrite: the flag is a false hole (band-tolerance, bead-phase, or
            # live-edge stub — three modes seen) or unfixable with current data. Park at did;
            # only NEW rows (a higher did) can change the outcome, and the memo re-verifies then.
            futile_now.add(key)
        with km.cursor() as cur:  # keep the heartbeat fresh through a long catch-up drain
            cur.execute("UPDATE km_workers SET last_seen = now() WHERE name = %s", (WORKER_NAME,))
        km.commit()
        _tick()

    # Rewrite the futile memo from this pass's live scan (bounded, no stale growth) and decide
    # whether every flagged band is parked-futile at this did.
    memo, all_parked = next_futile_memo(gap_futile, {str(int(lo)) for lo in gaps}, futile_now, did)
    save_gap_futile(km, server_id, device, memo, since)
    if attempted_all and all_parked:
        # The set of gaps is ONLY futile-at-current-did bands: the pass accomplished all it can,
        # so advance the cursor exactly like a hole-free pass (recovering/pending checks
        # included) — a false hole can never freeze the gap cursor again. But SHOUT once, by ISO
        # band start: operators MUST see parked bands. Silence is how the last three false-hole
        # modes hid; a band that never clears is an alert, not a no-op.
        parked = sorted(int(k) for k in memo)
        stamps = [datetime.fromtimestamp(b, tz=timezone.utc).isoformat() for b in parked]
        log.warning(
            f"gap repair parked {len(parked)} band(s) as futile at despiked_id {did}: "
            f"{stamps} — will retry when new rows touch them"
        )
        return total, _advance_gap_cursor(km, server_id, device, did, scan_cap, since)
    return total, (did, False)  # real change made (or drain deadline hit): re-dispatch


def _device_slice(args):
    """Pool worker: one device's incremental slice — own DB connection via
    connect() (never the parent's across spawn), incremental band then gap
    drain (prune_gaps refreshes km_workers.last_seen per band on this
    connection). On error returns the UNCHANGED seen so the parent's gate is
    not corrupted; one bad device must never kill the sweep."""
    server_id, device, tiers, now_ts, seen = args
    km = None
    try:
        km = connect()
        kept, front_behind, ceiling = process_device_incremental(
            km, server_id, device, tiers, now_ts
        )
        g, new_seen = prune_gaps(km, server_id, device, tiers, now_ts, seen, ceiling)
        return (server_id, device), kept + g, new_seen, front_behind, None
    except Exception as e:  # noqa: BLE001 — one bad device must not kill the sweep
        try:
            if km is not None:
                km.rollback()
        except Exception:
            pass
        log.error(f"incremental slice failed server={server_id} device={device}: {e!r}")
        return (server_id, device), 0, seen, False, "err"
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
                _get_pool().apply_async(
                    _device_slice, ((unit[0], unit[1], tiers, now_ts, _gap_seen.get(unit)),)
                ),
                time.monotonic(),
            )
        folded = 0
        for unit in [u for u, (r, _t) in _in_flight.items() if r.ready()]:
            _u, kept, new_seen, front_behind, err = _in_flight.pop(unit)[0].get()
            total += kept
            _gap_seen[unit] = new_seen
            # front still below the ceiling or holes remain -> back of the queue;
            # an errored device is NOT re-queued this pass (natural one-tick backoff)
            if err is None and (front_behind or (new_seen is not None and not new_seen[1])):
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
            _u, _kept, new_seen, _fb, _err = _in_flight.pop(unit)[0].get()
            _gap_seen[unit] = new_seen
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


def main():
    log.info(
        f"Pruner starting | source={KM_DB}.{SRC_TABLE} knots={SRC_KNOTS} lookback={LOOKBACK_S:.0f}s"
    )
    start_health_server()
    km = connect_with_retry()
    if km is None:
        return
    bootstrap(km)

    try:
        while not _stop:
            try:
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
                    },
                )

                if job:
                    job_id, kind, params = job
                    log.info(f"Claimed job #{job_id} {kind} {params}")
                    try:
                        # jobs pool over the SAME devices — never race an
                        # in-flight incremental slice's prune_band
                        _drain_in_flight(km)
                        if kind == "pruner.backfill":
                            status, result = run_backfill(km, job_id, params, tiers, now_ts)
                        elif kind == "pruner.rebuild":
                            status, result = run_rebuild(km, job_id, params, tiers, now_ts)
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
                        finish_job(km, job_id, status, result)
                        log.info(f"Job #{job_id} {status}: {result}")
                    except Exception as e:  # noqa: BLE001 — a bad job must not kill the worker
                        km.rollback()
                        finish_job(km, job_id, "failed", {"error": repr(e)})
                        log.error(f"Job #{job_id} failed: {e!r}")
                    continue  # claim next job / tick immediately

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
