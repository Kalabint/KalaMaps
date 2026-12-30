#!/usr/bin/env python3
"""
kalamaps_loader — the Traccar client.

Reads its data sources from km_connections (api_url + service_token per enabled
row), the device list from km_devices (server-manager synced), and pages
/api/positions per device into km_positions (the raw 1-year buffer), despiking in
place. The cursor lives in km_loader_state (fixtime master, id tiebreak; a fix
arriving later with a fixtime below the cursor is NOT re-fetched — see the
REORDER gotcha at the config block). coverage_window bounds the first touch.
Fetch+upsert is chunked per window (bounded memory); despike runs in bounded row
windows too, so a cold full-history pass never holds the whole table in RAM. For
now-all coverage the tick also runs a deep BACKFILL — loading the rest of history
back→front (oldest→newest, via the km_loader_state.backfill_at cursor anchored at a
reports/summary earliest probe) so the forward-temporal consumers can stream it.
Consumers poll their own tick (no NOTIFY). Liveness is the km_workers heartbeat
(out-of-process, what the System page reads) plus an in-process /health readiness
probe (in-memory last_tick); the loop is the single process (PID 1), so a crash
exits the container and Docker restarts it.

    km_connections (creds) + km_devices (which) ─▶ loader ─▶ km_positions

Steady state (loader.tick_seconds): per enabled connection, per device → fetch
from the live-edge cursor (km_loader_state), upsert
km_positions ON CONFLICT DO NOTHING, despike the is_spike IS NULL queue older than
the 300 s horizon, then (now-all) advance one back→front backfill chunk. Demand
path: a loader.fetch job pages a range in; its done is the consumer's "go ahead".

VERBATIM chain: speed in KNOTS, fixtime as naive UTC (the DB is naive UTC under a
UTC session — verified; we pin SET TIME ZONE 'UTC' at connect so EXTRACT(EPOCH)
is unambiguous). Nothing is computed at the door — lon/lat are stored as plain
columns (WGS84 by convention, like fixtime's naive-UTC); the pruner builds
km_pruned.geom at the kept-row insert, the first place a geometry is needed. The
despike uses km/h internally; the stored value stays knots.

server_id (the km_connections slug) is in every km_positions key — composite
(server_id, deviceid, id), deviceid bigint. Single server today.

Env:
    POSTGRES_HOST / PORT / USER / PASSWORD ; KM_DB (default kalamaps_db)
    LOADER_TICK_S             fallback tick when km_settings absent (default 60)
    LOADER_SEED_DAYS          first-touch bootstrap depth per device (default 365)
    LOADER_FETCH_WINDOW_DAYS  /api/positions paging window (default 7)
    LOADER_FULL_WINDOW_ROWS   a /api/positions answer of at least this many rows is
                              continued from its last fix time (default 1000)
    LOADER_PROCESS_BLOCK_DAYS despike+commit step within a fetched window (default 1)
    LOADER_DESPIKE_LOOKBACK_S despike backward context window (default 3600)
    LOADER_DESPIKE_WINDOW_ROWS despike row-window cap, bounds cold-pass memory (default 100000)
    LOADER_RETENTION_DAYS     rolling-buffer depth (default 365)
    LOADER_API_PORT           in-process /health port (default 5003)
    LOADER_HEALTH_STALE_S     /health 503 when the loop hasn't ticked in this long
    KM_LOADER_WORKERS         catch-up pool size (default cpu-2)
    KM_LOADER_CHUNK_STALL_S   evict an in-flight chunk after this long (default 900)
"""

import json
import logging
import multiprocessing as mp
import os
import signal
import threading
import time
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg2
import psycopg2.extras
import requests
import track_import
from despike import DespikeConfig, DPoint, despike

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("loader")

WORKER_NAME = "loader"
VERSION = "0.2.0"

PGHOST = os.environ.get("POSTGRES_HOST", "kalamaps_postgis")
PGPORT = int(os.environ.get("POSTGRES_PORT", "5432"))
PGUSER = os.environ.get("POSTGRES_USER", "kalamaps_user")
PGPASS = os.environ.get("POSTGRES_PASSWORD", "change_me_db_password")
KM_DB = os.environ.get("KM_DB", "kalamaps_db")

HORIZON_S = 300.0
DEFER_MAX_S = 86400.0
DEFAULT_TICK_S = float(os.environ.get("LOADER_TICK_S", 60))
# DB-down is not a crash: retry the connection in-process with backoff (cap
# RECONNECT_MAX_S) so a postgis bounce doesn't fast-cycle the container.
RECONNECT_BASE_S = float(os.environ.get("LOADER_RECONNECT_BASE_S", 5))
RECONNECT_MAX_S = float(os.environ.get("LOADER_RECONNECT_MAX_S", 30))
SEED_DAYS = float(os.environ.get("LOADER_SEED_DAYS", 365))
FETCH_WINDOW = timedelta(days=float(os.environ.get("LOADER_FETCH_WINDOW_DAYS", 7)))
# Despike+commit granularity WITHIN a fetched window. The fetch is sized by memory (one
# /positions call ~ FETCH_WINDOW), but a 7-day despike+commit is too coarse — it stalls
# the heartbeat and holds a pool worker. Process the fetched window in these smaller
# steps, one commit each, so the request count stays /FETCH_WINDOW while each unit of work
# stays bounded. Should be <= FETCH_WINDOW.
PROCESS_BLOCK = timedelta(days=float(os.environ.get("LOADER_PROCESS_BLOCK_DAYS", 1)))
# Traccar caps one /api/positions answer at report.maxPositions rows (50000 unless
# traccar.xml says otherwise), oldest first, and says nothing when it cuts. The cap
# is not readable over the API, so an answer of at least this many rows is taken as
# possibly cut and the window is continued from its last fix time (fetch_window).
# An answer that was complete costs one more request, of a row or two.
FULL_WINDOW_ROWS = int(os.environ.get("LOADER_FULL_WINDOW_ROWS", 1000))
# Backfill drains chunks back-to-back (a bulk sweep), not one per 60 s tick — the
# chunk work is ~150 ms so one-per-tick left the loader 99% idle. BACKFILL_DRAIN_S
# bounds one PUMP PASS of run_tick (dispatch + fold over the persistent pool), so the
# main loop keeps its heartbeat/settings/job cadence; chunks still in flight at the
# bound carry over to the next pass. While any device is still catching up the loop
# re-ticks after BACKFILL_BUSY_SLEEP_S instead of the full steady-state tick.
BACKFILL_DRAIN_S = float(os.environ.get("LOADER_BACKFILL_DRAIN_S", 20))
BACKFILL_BUSY_SLEEP_S = float(os.environ.get("LOADER_BACKFILL_BUSY_SLEEP_S", 1))
DESPIKE_LOOKBACK_S = float(os.environ.get("LOADER_DESPIKE_LOOKBACK_S", 3600))
# despike processes in bounded row windows so a full-history cold pass (a large device =
# many rows) never materialises the whole table in RAM. Each window re-feeds the
# DESPIKE_LOOKBACK_S warm-up before the frontier so the dwell machine reconstructs
# its state, then commits only id > frontier — verdict-equivalent to one full pass
# (open excursions defer via unresolved_t0; warm-up ≥ the machine's window_sec).
DESPIKE_WINDOW_ROWS = int(os.environ.get("LOADER_DESPIKE_WINDOW_ROWS", 100000))
# backfill chunk despike lead-out: the dwell machine needs up to real_move_sec of
# lookahead to hatch a move (or see a return), so a chunk reads this far past its
# upper bound for context. Intermediate chunks defer their open tail to the next
# chunk; the FINAL chunk needs the full window or an excursion straddling the
# recent-block boundary (started <real_move_sec before it) can't resolve.
BACKFILL_LEADOUT_S = DespikeConfig().real_move_sec
RETENTION_DAYS = float(os.environ.get("LOADER_RETENTION_DAYS", 365))
# Trailing raw buffer kept BELOW a rolling window's start: the boundary rows keep
# their despike warm-up context, and a small window bump re-covers the recent past
# without refetching Traccar. Without it the reap runs flush to the edge.
TRIM_TRAIL = timedelta(days=float(os.environ.get("LOADER_TRIM_TRAIL_DAYS", 7)))
# At most this many rows per reap_below call, so a long backlog spreads over ticks.
REAP_CAP = int(os.environ.get("LOADER_REAP_CAP", 500000))
# Late, out-of-fixtime-order arrivals BELOW the cursor. Traccar >=6.8 buffers each
# incoming location (~2.5 s default) and processes the flush in fixtime order, and a
# fully-offline device freezes lastUpdate so the catch-up target waits below its
# buffered data — which is why the old trailing-overlap re-fetch was ruled YAGNI.
# The ruling missed one mode (1969 rows): a
# tracker running TWO channels — live keepalives with current fixtimes that keep the
# cursor advancing, plus a full-rate log uploaded minutes-to-hours later whose older
# rows land below it, invisible to the pump forever. The pump now detects that upload
# AS IT HAPPENS (a fetched row whose serverTime is fresh yet far ahead of its fixTime
# is the visible top of the burst) and queues a bounded recovery loader.fetch over the
# window below the cursor — the existing demand path: idempotent upsert + fixtime-
# window despike (the id-frontier queue cannot reach rows whose receive-ordered ids
# sit below the already-resolved frontier). LATE_REFETCH_S only SEEDS the recovery
# depth: a burst can be days deep (device offline, buffering), so each recovery job
# measures whether it landed NEW rows and, if so, queues ONE continuation over twice
# its own span below itself — an exponential bottom-probe that stops at the first
# all-empty window or the retention floor. Total work is bounded by ~2x the true
# burst depth, and the probe is serialized through the job queue (one bounded job
# at a time), so a deep burst cannot starve the pump or hammer Traccar.
# The burst also has a TOP that is still moving: the flush runs for minutes in fixtime
# order, but the catch-up target is Traccar's lastUpdate (receive time), so the cursor
# jumps past fixtimes that have not arrived yet and they land below it (one tracker;
# most of that flush had skew under LATE_SKEW_S, so the detector cannot
# see them). The detector's job therefore spans its own fetch window too, and every
# detector-origin round that lands new rows queues one FOLLOW round from the newest row
# it inserted up to the pump cursor at run time. Rows arrive in fixtime order, so that
# window is exactly the hole; the chain stops at the first round that lands nothing.
LATE_SKEW_S = float(os.environ.get("KM_LOADER_LATE_SKEW_S", 300))
LATE_RECENT_S = float(os.environ.get("KM_LOADER_LATE_RECENT_S", 600))
LATE_REFETCH_S = float(os.environ.get("KM_LOADER_LATE_REFETCH_S", 21600))
# The inline detector is only the FAST path: it needs the burst's top to poke into a
# fetch window above the cursor, and a backlog uploaded after the device went quiet
# lands entirely below it (one event cleared the cursor by 14 s of
# keepalive timing). No Traccar API answers "are there rows below the cursor we
# lack" cheaply, so the GUARANTEE is periodic reconciliation: every RECON_INTERVAL_S
# per device, re-fetch the trailing RECON_WINDOW_S below the cursor through the same
# idempotent late_recovery job — detection by insertion, deepened by the
# bottom-probe when the window lands new rows. One deduped job per device per
# interval, paged like any fetch. RECON_INTERVAL_S=0 disables.
RECON_INTERVAL_S = float(os.environ.get("KM_LOADER_RECON_INTERVAL_S", 21600))
RECON_WINDOW_S = float(os.environ.get("KM_LOADER_RECON_WINDOW_S", 86400))
HEALTH_PORT = int(os.environ.get("LOADER_API_PORT", "5003"))
HEALTH_STALE_S = float(os.environ.get("LOADER_HEALTH_STALE_S", max(180.0, 3 * DEFAULT_TICK_S)))

# speed: stored verbatim in knots; the despike machine needs km/h (in memory only)
KNOTS_TO_KMH = 1.852

SCHEMA_FILE = os.path.join(os.path.dirname(__file__), "schema.sql")
MIGRATIONS_FILE = os.path.join(os.path.dirname(__file__), "migrations.sql")

_stop = False
_last_tick = time.time()  # in-memory liveness; updated each loop + per device


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — stopping after current unit of work")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


# ── in-process /health (readiness; the loop is PID 1 so a crash exits) ──────────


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


def _tick():
    global _last_tick
    _last_tick = time.time()
    return _last_tick


# ── DB ───────────────────────────────────────────────────────────────────────


def connect():
    # A wait for a lock ends in an error the loop recovers from, instead of a silent hang;
    # a transaction left open by mistake is ended instead of holding its locks.
    c = psycopg2.connect(
        host=PGHOST,
        port=PGPORT,
        user=PGUSER,
        password=PGPASS,
        dbname=KM_DB,
        options="-c lock_timeout=120s -c idle_in_transaction_session_timeout=600s",
    )
    # naive-UTC convention: pin the session tz so EXTRACT(EPOCH FROM fixtime) and
    # to_timestamp() agree with the stored naive-UTC values and with time.time().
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


# ── time helpers (naive↔aware boundary; both ends UTC) ─────────────────────────


def _parse_fixtime(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _to_naive(dt_aware):
    return dt_aware.astimezone(timezone.utc).replace(tzinfo=None)


# ── Traccar REST (per connection) ──────────────────────────────────────────────


def traccar_get(conn, path, params=None):
    r = requests.get(
        f"{conn['api_url'].rstrip('/')}{path}",
        params=params,
        headers={"Authorization": f"Bearer {conn['token']}", "Accept": "application/json"},
        timeout=60,
    )
    r.raise_for_status()
    return r.json()


# ── Per-connection auth state (token 401) ──────────────────────────────────────
# Surfaced to the connections UI via km_connections.last_auth_error. Written on a
# TRANSITION only (in-memory guard), so a dead token does not write every tick.
_auth_failed: set = set()


def is_401(e):
    return (
        isinstance(e, requests.HTTPError)
        and e.response is not None
        and e.response.status_code == 401
    )


def note_auth(km, server_id, ok):
    """Stamp (ok=False) or clear (ok=True) a connection's token-rejected flag, on
    transition only — the first 401 sets last_auth_error, the first success clears it."""
    if ok and server_id in _auth_failed:
        _auth_failed.discard(server_id)
        with km.cursor() as cur:
            cur.execute(
                "UPDATE km_connections SET last_auth_error = NULL WHERE server_id = %s",
                (server_id,),
            )
        km.commit()
    elif not ok and server_id not in _auth_failed:
        _auth_failed.add(server_id)
        with km.cursor() as cur:
            cur.execute(
                "UPDATE km_connections SET last_auth_error = now() "
                "WHERE server_id = %s AND last_auth_error IS NULL",
                (server_id,),
            )
        km.commit()


# (range paging lives in fetch_range below — it upserts each window before
# fetching the next, so memory is bounded regardless of range size.)


# ── control plane ──────────────────────────────────────────────────────────────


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
                for t in texts:
                    cur.execute(t)
            conn.commit()
            return
        except (psycopg2.errors.LockNotAvailable, psycopg2.errors.DeadlockDetected) as e:
            conn.rollback()
            log.warning(f"schema: {type(e).__name__}, try {attempt} — again in 5 s")
            time.sleep(5)


# Window devices whose raw rows were trimmed before trim_windows kept grow_floor honest: a
# km_pruned row exists in [grow_floor, heal_to), so grow_floor claims a sweep that raw no
# longer holds. heal_to = LEAST(MIN(km_positions.fixtime), now - window - TRIM_TRAIL): what
# trim_windows itself would have stamped, so it stays below the current window floor (a data
# gap above the trim bound cannot fire a grow). Window devices only: an All device's raw is
# reaped by retention() by design, and raising its floor would re-fire a full-history grow
# at every start. One ORDER BY fixtime LIMIT 1 probe on km_positions and one range LIMIT 1
# probe on km_pruned per device, both on the (server_id, deviceid, fixtime) indexes.
# Idempotent: afterwards grow_floor = heal_to, so no km_pruned row is left in the range.
HEAL_GROW_FLOOR_SQL = """
    UPDATE km_loader_state s SET grow_floor = GREATEST(s.grow_floor, r.heal_to), updated_at = now()
    FROM (SELECT ls.server_id, ls.deviceid, ls.grow_floor AS old_floor, h.heal_to
            FROM km_loader_state ls
            JOIN km_devices d ON d.server_id = ls.server_id AND d.device_id = ls.deviceid
                             AND d.coverage_window IS NOT NULL
            CROSS JOIN LATERAL (SELECT fixtime AS raw_min FROM km_positions p
                                 WHERE p.server_id = ls.server_id AND p.deviceid = ls.deviceid
                                 ORDER BY fixtime LIMIT 1) m
            CROSS JOIN LATERAL (SELECT LEAST(m.raw_min, (now() AT TIME ZONE 'UTC')
                                                         - d.coverage_window - %s) AS heal_to) h
           WHERE (ls.grow_floor IS NULL OR h.heal_to > ls.grow_floor)
             AND EXISTS (SELECT 1 FROM km_pruned q
                          WHERE q.server_id = ls.server_id AND q.deviceid = ls.deviceid
                            AND q.fixtime < h.heal_to
                            AND (ls.grow_floor IS NULL OR q.fixtime >= ls.grow_floor)
                          LIMIT 1)) r
    WHERE s.server_id = r.server_id AND s.deviceid = r.deviceid
    RETURNING s.server_id, s.deviceid, r.old_floor, s.grow_floor
"""


def heal_grow_floor(km):
    """One-off at startup: raise grow_floor for window devices trimmed before trim_windows
    kept it honest, so widening their coverage fires a grow. Logs the devices it raised (a
    no-op on later runs). km_pruned is the pruner's table: without it (fresh volume, pruner
    never started) nothing can have been trimmed, so return before querying it."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT to_regclass('km_pruned'), to_regclass('km_loader_state'), "
            "to_regclass('km_devices')"
        )
        present = all(cur.fetchone())
    km.commit()
    if not present:
        return []
    with km.cursor() as cur:
        cur.execute(HEAL_GROW_FLOOR_SQL, (TRIM_TRAIL,))
        rows = cur.fetchall()
    km.commit()
    for sid, dev, old, new in rows:
        log.info(f"grow_floor healed {sid}/{dev}: {old} -> {new} (raw trimmed below it)")
    return rows


def bootstrap(km):
    """Migrations first (an older database to the current shape), then the schema, in one
    transaction under one lock timeout."""
    texts = []
    for path in (MIGRATIONS_FILE, SCHEMA_FILE):
        with open(path) as f:
            texts.append(f.read())
    _apply_sql(km, texts)
    heal_grow_floor(km)
    log.info("Bootstrap complete")


def reclaim_orphans(km):
    """A loader.fetch left 'running' by a crashed loader is requeued on startup
    (claim only picks 'queued', so it would otherwise leak forever)."""
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_jobs SET status='queued', worker=NULL, started_at=NULL "
            "WHERE kind='loader.fetch' AND status='running'"
        )
        n = cur.rowcount
    km.commit()
    if n:
        log.info(f"reclaimed {n} orphaned running job(s)")


def despike_config(s):
    """The filter as the settings have it (s: km_settings key -> value); unset keys keep
    DespikeConfig's defaults."""
    d = DespikeConfig()
    return DespikeConfig(
        jump_kmh=float(s.get("loader.jump_kmh", d.jump_kmh)),
        jitter_gate_kmh=float(s.get("loader.slow_excursion_kmh", d.jitter_gate_kmh)),
        drift_reach_m=float(s.get("loader.drift_reach_m", d.drift_reach_m)),
        edge_kmh=float(s.get("loader.departure_edge_kmh", d.edge_kmh)),
        carried_share=float(s.get("loader.speed_share_pct", d.carried_share * 100)) / 100,
    )


# The config every despike() of this process runs with: set from the settings once per
# run of the main loop, and handed to each pool worker with its chunk.
_despike_cfg = DespikeConfig()


def use_despike_config(cfg):
    global _despike_cfg
    _despike_cfg = cfg


def snapshot_settings(km):
    with km.cursor() as cur:
        cur.execute("SELECT key, value FROM km_settings WHERE key LIKE 'loader.%%'")
        s = {k: v for k, v in cur.fetchall()}
    km.commit()
    # No loader.enabled: the gate is whether an enabled km_connections data-source
    # row exists. tick + retention remain runtime knobs.
    return {
        "despike": despike_config(s),
        "tick_s": float(s.get("loader.tick_seconds", DEFAULT_TICK_S)),
        "retention_enabled": s.get("loader.retention_enabled", False),
        "retention_days": float(s.get("loader.retention_days", RETENTION_DAYS)),
    }


def data_sources(km):
    """Enabled km_connections rows that are data sources (have an API URL + token).
    Each yields its server_id (the multi-server key), api_url and token."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT server_id, api_url, service_token FROM km_connections "
            "WHERE enabled AND api_url IS NOT NULL AND service_token IS NOT NULL "
            "ORDER BY server_id"
        )
        rows = cur.fetchall()
    km.commit()
    return [{"server_id": r[0], "api_url": r[1], "token": r[2]} for r in rows]


_push_failed = False  # log the push-unit failure once per transition, not every tick


def push_units(km):
    """(server_id, device_id) of enabled devices whose rows are pushed into km_positions by
    another component (km_devices.source <> 'traccar', e.g. the webservice OsmAnd receiver)
    and whose server_id has no Traccar data source. They get the same housekeeping as
    Traccar devices (despike, frontier, trim, retention) but nothing is fetched."""
    global _push_failed
    try:
        rows = _push_units_query(km)
    except psycopg2.Error as e:
        km.rollback()
        if not _push_failed:
            _push_failed = True
            log.error(f"push_units failed, push devices skipped: {e!r}")
        return []
    _push_failed = False
    return rows


def _push_units_query(km):
    with km.cursor() as cur:
        cur.execute(
            """SELECT d.server_id, d.device_id FROM km_devices d
               WHERE NOT d.disabled AND d.source <> 'traccar'
                 AND NOT EXISTS (SELECT 1 FROM km_connections c
                                 WHERE c.server_id = d.server_id AND c.enabled
                                   AND c.api_url IS NOT NULL AND c.service_token IS NOT NULL)
               ORDER BY d.server_id, d.device_id"""
        )
        rows = cur.fetchall()
    km.commit()
    return [(r[0], r[1]) for r in rows]


def has_pending(km, server_id, device):
    """True when the device has unresolved rows (is_spike IS NULL); index-only probe on
    km_positions_pending_idx."""
    try:
        with km.cursor() as cur:
            cur.execute(
                "SELECT EXISTS (SELECT 1 FROM km_positions "
                "WHERE server_id=%s AND deviceid=%s AND is_spike IS NULL)",
                (server_id, device),
            )
            found = cur.fetchone()[0]
        km.commit()
    except psycopg2.Error as e:
        km.rollback()
        log.error(f"{server_id}/{device}: has_pending failed: {e!r}")
        return False
    return found


def server_devices(km, server_id):
    """ENABLED devices only. A disabled device (coverage off) is not loaded — newly
    synced devices default to disabled, so an export only starts once the operator
    sets coverage (we don't know the wanted date range at sync time)."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT device_id FROM km_devices WHERE server_id = %s AND NOT disabled "
            "ORDER BY device_id",
            (server_id,),
        )
        rows = cur.fetchall()
    km.commit()
    return [r[0] for r in rows]


def heartbeat_detail(settings, srcs, pushed, job):
    """The km_workers.detail payload. retention_days is the effective cap (settings, else the
    LOADER_RETENTION_DAYS env default) or None when retention is off, so the status page reads
    the cutoff here instead of re-deriving it."""
    return {
        "tick_s": settings["tick_s"],
        "sources": len(srcs),
        "push_units": len(pushed),
        "current_job": job[0] if job else None,
        "retention_days": settings["retention_days"] if settings["retention_enabled"] else None,
        **_busy(),
    }


def bump_heartbeat(km):
    """Refresh km_workers.last_seen mid-sweep — a long backfill tick must not look
    'dead' on the System page (the heartbeat is otherwise per-tick, not per-device)."""
    with km.cursor() as cur:
        cur.execute("UPDATE km_workers SET last_seen = now() WHERE name = %s", (WORKER_NAME,))
    km.commit()


HEARTBEAT_MIN_S = 5.0  # throttle for beat(): the catch-up drain loop beats at the same cadence
_last_beat = 0.0  # monotonic time of the last beat()


def beat(km):
    """bump_heartbeat at most once per HEARTBEAT_MIN_S. For code that runs a long job in the
    main loop (run_fetch) and calls it per step and per batch."""
    global _last_beat
    now = time.monotonic()
    if now - _last_beat >= HEARTBEAT_MIN_S:
        bump_heartbeat(km)
        _last_beat = now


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


# ── fetch + upsert ─────────────────────────────────────────────────────────────


def _row(server_id, device, p):
    """One Traccar position dict → an INSERT tuple, or None if it lacks the
    load-bearing fields or is a null-island (0,0) no-fix sentinel. Verbatim
    values; fixtime naive UTC."""
    lat, lon = p.get("latitude"), p.get("longitude")
    if lat is None or lon is None or not p.get("fixTime"):
        return None
    if lat == 0 and lon == 0:
        return None  # (0,0) is the GPS no-fix sentinel, never a real position;
        # drop at ingest so it never reaches km_positions / h3 / despike
    fix = _to_naive(_parse_fixtime(p["fixTime"]))
    attrs = p.get("attributes")
    return (
        server_id,
        p["id"],
        device,
        fix,
        lon,
        lat,
        p.get("speed"),
        p.get("course"),
        p.get("altitude"),
        p.get("accuracy"),
        json.dumps(attrs) if attrs is not None else None,
    )


def _upsert_rows(cur, rows):
    """execute_values upsert on an OPEN cursor — the caller owns the transaction
    (so an upsert can share one commit with a cursor advance: see _backfill_chunk)."""
    psycopg2.extras.execute_values(
        cur,
        """INSERT INTO km_positions
             (server_id, id, deviceid, fixtime, lon, lat, speed, course, altitude, accuracy, attributes)
           VALUES %s
           ON CONFLICT (server_id, deviceid, id) DO NOTHING""",
        rows,
        template="(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
        page_size=1000,
    )


def _upsert_batch(km, server_id, device, raw_positions):
    """Upsert one window of raw Traccar dicts. Returns rows fetched (post-filter)."""
    rows = [r for r in (_row(server_id, device, p) for p in raw_positions) if r is not None]
    if not rows:
        return 0
    with km.cursor() as cur:
        _upsert_rows(cur, rows)
    km.commit()
    return len(rows)


def _last_fixtime(batch):
    """The latest fixTime in a batch as an aware datetime, or None if no row has a readable one."""
    last = None
    for p in batch:
        try:
            fix = _parse_fixtime(p["fixTime"])
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        if last is None or fix > last:
            last = fix
    return last


def fetch_window(conn, device, lo_aware, hi_aware):
    """Yield every position of one [lo, hi] window as one or more batches. Traccar
    cuts an answer at report.maxPositions rows without saying so (see
    FULL_WINDOW_ROWS), so an answer that large is continued from its last fix
    time until one comes back short. The continuation starts ON the last fix
    time, not after it, so rows sharing that fix time are not lost; the repeated
    rows are dropped by the upsert. Only from/to bound the request, never `limit`."""
    frm = lo_aware
    while True:
        batch = traccar_get(
            conn,
            "/positions",
            {"deviceId": device, "from": frm.isoformat(), "to": hi_aware.isoformat()},
        )
        yield batch
        if FULL_WINDOW_ROWS <= 0 or len(batch) < FULL_WINDOW_ROWS:
            return
        last = _last_fixtime(batch)
        if last is None or last <= frm:
            # A full answer that does not move forward: every row shares one fix
            # time. from/to cannot step past it, so stop instead of looping.
            log.warning(
                f"{conn['server_id']}/{device}: {len(batch)} positions at one fix time "
                f"({frm.isoformat()}); the rest of the window to {hi_aware.isoformat()} "
                "may be cut by Traccar's report.maxPositions"
            )
            return
        frm = last


def fetch_range(km, conn, device, frm_aware, to_aware, step=None):
    """Page /api/positions over [frm, to) in FETCH_WINDOW slices, upserting each
    batch before fetching the next — bounded memory regardless of range size.
    `step(lo)` is told where each slice starts; it returning False stops the range (a
    cancelled job). Returns rows fetched (pre-dedup; the trailing overlap re-fetches a
    little). Each batch beats the heartbeat (throttled): one slice can take minutes."""
    total = 0
    lo = frm_aware
    while lo < to_aware:
        if _stop or (step is not None and step(lo) is False):
            break
        hi = min(lo + FETCH_WINDOW, to_aware)
        for batch in fetch_window(conn, device, lo, hi):
            total += _upsert_batch(km, conn["server_id"], device, batch)
            _tick()
            beat(km)
        lo = hi
    return total


# ── cursor (km_loader_state; fixtime is master, id is the tiebreak) ────────────


def coverage_window(km, server_id, device):
    """The device's coverage as a timedelta, or None = full history (now-all)."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT coverage_window FROM km_devices WHERE server_id=%s AND device_id=%s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    return row[0] if row and row[0] is not None else None


def load_state(km, server_id, device):
    """The device's loader cursor, or None if never loaded."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT backfill_at, despiked_fixtime, despiked_id, earliest_fixtime, grow_floor "
            "FROM km_loader_state WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    if not row:
        return None
    return {
        "backfill_at": row[0],
        "despiked_fixtime": row[1],
        "despiked_id": row[2],
        "earliest_fixtime": row[3],
        "grow_floor": row[4],
    }


# ── despike pass (verdict applied in place; frontier derived; windowed) ─────────


def _dpoint(r):
    """(id, fixtime epoch, lon, lat, speed in knots, accuracy, ...) as a DPoint."""
    return DPoint(
        r[0],
        float(r[1]),
        float(r[2]),
        float(r[3]),
        (r[4] or 0.0) * KNOTS_TO_KMH,
        float(r[5] or 0.0),
    )


def _despike_window(km, server_id, device, horizon):
    """Despike ONE bounded row window at the current frontier. Returns
    (n_clean, n_spike, reason_counts, advanced); advanced=False (no interior
    resolved) tells the caller to stop — the live edge, or out of data. The
    frontier is DERIVED: max(id) where is_spike is resolved. A DESPIKE_LOOKBACK_S
    warm-up before the frontier is re-fed (re-classified but NOT re-committed) so
    the dwell machine reconstructs its state; only id > frontier is committed, so
    the verdict equals a single full-history pass. Never resolves past an OPEN
    excursion (its verdict needs the next fix), bounded by DEFER_MAX_S."""
    with km.cursor() as cur:
        cur.execute(
            # positive ids only: rows imported from a file have negative ones, which must
            # never stand as the frontier (track_import despikes them by fixtime)
            "SELECT max(id) FROM km_positions "
            "WHERE server_id=%s AND deviceid=%s AND is_spike IS NOT NULL AND id > 0",
            (server_id, device),
        )
        frontier = cur.fetchone()[0] or 0
        # dwell context: start a lookback before the frontier fix (or the earliest
        # row when nothing is resolved yet).
        cur.execute(
            "SELECT EXTRACT(EPOCH FROM fixtime) FROM km_positions "
            "WHERE server_id=%s AND deviceid=%s AND id=%s",
            (server_id, device, frontier),
        )
        a = cur.fetchone()
        anchor = float(a[0]) if a and a[0] is not None else None
        if anchor is None:
            cur.execute(
                "SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM km_positions "
                "WHERE server_id=%s AND deviceid=%s AND id > 0",
                (server_id, device),
            )
            m = cur.fetchone()
            anchor = float(m[0]) if m and m[0] is not None else None
        if anchor is None:
            km.commit()
            return 0, 0, Counter(), False
        cur.execute(
            """SELECT id, EXTRACT(EPOCH FROM fixtime), lon, lat, speed, accuracy
               FROM km_positions
               WHERE server_id=%s AND deviceid=%s AND fixtime >= to_timestamp(%s)
               ORDER BY fixtime, id
               LIMIT %s""",
            (server_id, device, anchor - DESPIKE_LOOKBACK_S, DESPIKE_WINDOW_ROWS),
        )
        src = cur.fetchall()
    km.commit()
    if len(src) < 2:
        return 0, 0, Counter(), False

    pts = [_dpoint(r) for r in src]
    res = despike(pts, _despike_cfg)
    reason_by_id = {p.id: reason for p, reason in res.rejects}

    cutoff = horizon
    open_t0 = res.unresolved_t0
    # A full window means the row LIMIT truncated it — more data follows, so the
    # end despike saw is ARTIFICIAL. An open excursion there MUST defer to the next
    # window (which carries its resolving context) regardless of age; committing it
    # now would keep a spike that the single pass would have closed and rejected.
    # Only at the genuine end of available data (a short window = the live edge)
    # does DEFER_MAX_S apply, so a dead device cannot stall the edge forever.
    truncated = len(src) >= DESPIKE_WINDOW_ROWS
    if open_t0 is not None and (truncated or (horizon - open_t0) <= DEFER_MAX_S):
        cutoff = min(horizon, open_t0)

    resolved = [p.id for p in pts if p.id > frontier and p.t < cutoff]
    if not resolved:
        return 0, 0, Counter(), False

    clean_ids = [pid for pid in resolved if pid not in reason_by_id]
    spike_ids = [pid for pid in resolved if pid in reason_by_id]
    with km.cursor() as cur:
        if clean_ids:
            cur.execute(
                "UPDATE km_positions SET is_spike=false "
                "WHERE server_id=%s AND deviceid=%s AND id = ANY(%s)",
                (server_id, device, clean_ids),
            )
        if spike_ids:
            cur.execute(
                "UPDATE km_positions SET is_spike=true "
                "WHERE server_id=%s AND deviceid=%s AND id = ANY(%s)",
                (server_id, device, spike_ids),
            )
    km.commit()
    # advance the despike edge in km_loader_state (fixtime master, id tiebreak):
    # consumers read clean rows at or below it.
    with km.cursor() as cur:
        cur.execute(
            "SELECT max(fixtime) FROM km_positions "
            "WHERE server_id=%s AND deviceid=%s AND is_spike IS NOT NULL",
            (server_id, device),
        )
        dfix = cur.fetchone()[0]
        if dfix is not None:
            cur.execute(
                "SELECT max(id) FROM km_positions WHERE server_id=%s AND deviceid=%s "
                "AND is_spike IS NOT NULL AND fixtime=%s",
                (server_id, device, dfix),
            )
            did = cur.fetchone()[0] or 0
            cur.execute(
                """INSERT INTO km_loader_state (server_id, deviceid, despiked_fixtime, despiked_id, updated_at)
                   VALUES (%s,%s,%s,%s, now())
                   ON CONFLICT (server_id, deviceid) DO UPDATE SET
                     despiked_fixtime = GREATEST(COALESCE(km_loader_state.despiked_fixtime,'-infinity'::timestamp), EXCLUDED.despiked_fixtime),
                     despiked_id = CASE WHEN EXCLUDED.despiked_fixtime >= COALESCE(km_loader_state.despiked_fixtime,'-infinity'::timestamp)
                                        THEN EXCLUDED.despiked_id ELSE km_loader_state.despiked_id END,
                     updated_at = now()""",
                (server_id, device, dfix, did),
            )
    km.commit()
    return len(clean_ids), len(spike_ids), Counter(reason_by_id[pid] for pid in spike_ids), True


def _out_of_budget(deadline):
    return deadline is not None and time.monotonic() >= deadline


def despike_device(km, server_id, device, now_ts, budget_s=None):
    """Classify pending rows (is_spike IS NULL) older than the 300 s horizon and
    set is_spike, in bounded row windows (see _despike_window) so a cold full-history
    pass stays within DESPIKE_WINDOW_ROWS in RAM. Loops until a window resolves
    nothing — the live edge, or out of data (the frontier strictly advances each
    committed window, so this terminates). Flagged rows STAY (is_spike=true, audit);
    consumers read is_spike=false at or below the despiked edge. budget_s (None = unbounded)
    stops starting new windows once spent; leftovers stay pending for the next call."""
    horizon = now_ts - HORIZON_S
    deadline = None if budget_s is None else time.monotonic() + budget_s
    total_clean = total_spike = 0
    counts = Counter()
    while not _stop and not _out_of_budget(deadline):
        c, s, wc, advanced = _despike_window(km, server_id, device, horizon)
        total_clean += c
        total_spike += s
        counts += wc
        _tick()  # a long cold pass must keep liveness fresh between windows
        if not advanced:
            break
    if total_spike:
        log.info(
            f"{server_id}/{device}: despike flagged {total_spike} spikes "
            f"{dict(counts)}, cleared {total_clean}"
        )
    return total_clean, total_spike


# ── deep backward backfill (now-all coverage; back→front, crash-safe) ───────────


def probe_earliest(conn, device):
    """The device's earliest fixtime in Traccar via reports/summary (aggregate;
    never materialises raw positions — unlike /positions, which streams the whole
    range and OOMs). Returns a naive-UTC datetime, or None if the device has no
    data. One call per device; the result is cached in km_loader_state."""
    rows = traccar_get(
        conn,
        "/reports/summary",
        {
            "deviceId": device,
            "from": "2000-01-01T00:00:00.000Z",
            "to": datetime.now(timezone.utc).isoformat(),
            "daily": "false",
        },
    )
    if not rows or not rows[0].get("startTime"):
        return None
    return _to_naive(_parse_fixtime(rows[0]["startTime"]))


def cache_earliest(km, server_id, device, earliest_naive):
    """Cache the reports/summary earliest probe (real_low) in earliest_fixtime — the one
    coverage mark not derivable from km_positions. INSERT-or-update so it persists before the
    despike-frontier row exists; no backfill_at arm (the forward cursor is resolved from the
    data + coverage in _resolve_cursor)."""
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_loader_state (server_id, deviceid, earliest_fixtime, updated_at)
               VALUES (%s,%s,%s, now())
               ON CONFLICT (server_id, deviceid) DO UPDATE
               SET earliest_fixtime = EXCLUDED.earliest_fixtime, updated_at = now()""",
            (server_id, device, earliest_naive),
        )
    km.commit()


def position_extent(km, server_id, device):
    """(min_fixtime, max_fixtime) of the device's fetched km_positions in naive UTC, or
    (None, None) for an empty buffer. The derived bottom/top edge; replaces the stored
    swept_floor cursor (a stored cursor desyncs from manual deletes). Rows imported from a
    file (negative ids) say nothing about what was fetched: counted, an old import would
    hide the range below it from a widened coverage."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT min(fixtime), max(fixtime) FROM km_positions "
            "WHERE server_id=%s AND deviceid=%s AND id > 0",
            (server_id, device),
        )
        lo, hi = cur.fetchone()
    km.commit()
    return lo, hi


def ensure_real_low(km, conn, device):
    """The device's real earliest fixtime (reports/summary probe), cached in earliest_fixtime
    — probed once per device (any coverage). The grow floor clamps to it so a window floor
    below the device's real data can't re-trigger a grow on the empty range below it. None if
    the device has no data in Traccar."""
    server_id = conn["server_id"]
    st = load_state(km, server_id, device)
    if st and st["earliest_fixtime"] is not None:
        return st["earliest_fixtime"]
    earliest = probe_earliest(conn, device)
    if earliest is not None:
        cache_earliest(km, server_id, device, earliest)
    return earliest


def late_upload_span(batch, lo_ts, hi_ts, now_ts):
    """Detect an in-progress delayed log upload in a fetched /positions [lo, hi) batch.
    Signal: a row whose serverTime is RECENT (this is a live upload — a historical
    row re-fetched later keeps its original ingest-time serverTime and must not
    re-trigger) yet trails its fixTime by more than LATE_SKEW_S. That row is the
    visible top of a burst whose older rows sit below the window AND whose newer rows
    are still in flight inside it: Traccar writes the flush in fixtime order while
    the catch-up target (lastUpdate) already reads receive time, so the cursor
    moves to hi before they land. Returns the recovery
    span (lo - LATE_REFETCH_S, hi) or None; run_fetch follows the rest of the flush."""
    for p in batch:
        st, ft = p.get("serverTime"), p.get("fixTime")
        if not st or not ft:
            continue
        # A malformed timestamp string must not escape: this runs BEFORE the chunk's
        # upsert, so a raise here wedged the device's catch-up permanently — the
        # identical batch was refetched and re-crashed every scan. Skip the row.
        try:
            st_ts = _parse_fixtime(st).timestamp()
            ft_ts = _parse_fixtime(ft).timestamp()
        except ValueError:
            continue
        if now_ts - st_ts > LATE_RECENT_S:
            continue
        if st_ts - ft_ts > LATE_SKEW_S:
            return (lo_ts - LATE_REFETCH_S, hi_ts)
    return None


def queue_late_recovery(km, server_id, device, lo_ts, hi_ts, recon=False):
    """Queue the bounded recovery loader.fetch for a detected late upload (or a
    periodic recon sweep). Skipped while a fetch job for this device is already
    queued/running — the job itself is idempotent (ON CONFLICT upsert), so an
    extra one only wastes a request."""
    params = {
        "device_ids": [device],
        # device_ids are numeric Traccar ids, shared across connections — without the
        # server pin a probe runs against BOTH servers (and dedups across them).
        # run_fetch skips non-matching connections when server_id is present.
        "server_id": server_id,
        "from": datetime.fromtimestamp(lo_ts, timezone.utc).isoformat(),
        "to": datetime.fromtimestamp(hi_ts, timezone.utc).isoformat(),
        "late_recovery": True,
    }
    if recon:
        params["recon"] = True
    else:
        params["follow"] = 0  # round 0 of the top-follow, see run_fetch
    with km.cursor() as cur:
        # coalesce: a job without server_id (operator demand fetch, runs against every
        # connection) still dedups for all of them; a pinned job dedups only its own.
        cur.execute(
            "SELECT 1 FROM km_jobs WHERE kind='loader.fetch' AND status IN ('queued','running')"
            " AND params->'device_ids' @> to_jsonb(%s::bigint)"
            " AND coalesce(params->>'server_id', %s) = %s LIMIT 1",
            (device, server_id, server_id),
        )
        if cur.fetchone():
            km.commit()
            return False
        cur.execute(
            "INSERT INTO km_jobs (kind, params) VALUES ('loader.fetch', %s)",
            (json.dumps(params),),
        )
    km.commit()
    log.info(
        f"{server_id}/{device}: {'recon sweep' if recon else 'late upload detected'} — "
        f"queued recovery fetch [{datetime.fromtimestamp(lo_ts, timezone.utc):%Y-%m-%d %H:%M} … "
        f"{datetime.fromtimestamp(hi_ts, timezone.utc):%Y-%m-%d %H:%M}]"
    )
    return True


# (server_id, device) -> created_at of its newest recon job as last read. That only moves
# forward (km_jobs rows are never deleted, and another loader can only add a later one), so
# while it is younger than the interval the query cannot answer "due" and is not asked.
_recon_seen: dict = {}


def _maybe_queue_recon(km, conn, device, cursor_naive):
    """Periodic reconciliation — the guarantee behind the inline detector (see the
    late-arrival config block). Due when no recon job for this device was created
    within RECON_INTERVAL_S; the sweep covers the trailing RECON_WINDOW_S below
    the device's live cursor.

    The same cadence refreshes the earliest-history probe: ensure_real_low caches
    it once, so bulk-imported PRE-history (Google Timeline 2013-2017 injected in
    2026 for a device whose earliest was cached at 2017) stayed invisible to the
    backfill forever. A probe LOWER than the cache updates earliest_fixtime and
    the grow rewind re-sweeps the new range through the normal backfill; a higher
    probe is ignored (Traccar losing history must not raise our floor)."""
    if RECON_INTERVAL_S <= 0:
        return False
    server_id = conn["server_id"]
    key = (server_id, device)

    def recent(created_at):
        return (
            created_at is not None
            and (datetime.now(timezone.utc) - created_at).total_seconds() < RECON_INTERVAL_S
        )

    if recent(_recon_seen.get(key)):
        return False
    with km.cursor() as cur:
        # per-(server, device) cadence: recon jobs carry server_id, and without the match
        # one server's sweep would suppress the other's forever on a shared device id
        cur.execute(
            "SELECT max(created_at) FROM km_jobs"
            " WHERE kind='loader.fetch' AND params->>'recon' = 'true'"
            "   AND params->'device_ids' @> to_jsonb(%s::bigint)"
            "   AND coalesce(params->>'server_id', %s) = %s",
            (device, server_id, server_id),
        )
        last = cur.fetchone()[0]
    km.commit()
    _recon_seen[key] = last
    if recent(last):
        return False
    st = load_state(km, server_id, device)
    cached = st["earliest_fixtime"] if st else None
    probed = probe_earliest(conn, device)
    if probed is not None and (cached is None or probed < cached):
        cache_earliest(km, server_id, device, probed)
        log.info(
            f"{server_id}/{device}: earliest history grew {cached} -> {probed} — "
            "the backfill re-sweeps the new range"
        )
    to_ts = cursor_naive.replace(tzinfo=timezone.utc).timestamp()
    return queue_late_recovery(km, server_id, device, to_ts - RECON_WINDOW_S, to_ts, recon=True)


def _backfill_chunk(km, conn, device, lo_naive, hi_naive):
    """Fetch ONE [lo, hi) window (default 7 d; one /positions call unless Traccar cut the
    answer short, see fetch_window), then despike + advance the cursor in PROCESS_BLOCK
    (default 1 d) steps, each its own commit. Decoupling fetch from process keeps the
    request count low (one HTTP per fetch window, not per block) while bounding each
    despike/commit, so a dense window can't stall the
    heartbeat or hold a round-robin turn open with one giant transaction. Crash-safe: the
    raw upsert is idempotent (ON CONFLICT) and backfill_at advances per committed block,
    so a crash re-fetches the window and resumes from the last committed block. Returns
    rows fetched."""
    server_id = conn["server_id"]
    lo_aware = lo_naive.replace(tzinfo=timezone.utc)
    hi_aware = hi_naive.replace(tzinfo=timezone.utc)
    fetched = 0
    span = None
    for batch in fetch_window(conn, device, lo_aware, hi_aware):
        span = span or late_upload_span(
            batch, lo_aware.timestamp(), hi_aware.timestamp(), time.time()
        )
        # raw committed per batch; despike then resolves it block by block
        fetched += _upsert_batch(km, server_id, device, batch)
    if span:
        queue_late_recovery(km, server_id, device, *span)

    block_lo = lo_naive
    while block_lo < hi_naive and not _stop:
        block_hi = min(block_lo + PROCESS_BLOCK, hi_naive)
        advanced = _despike_block(km, server_id, device, block_lo, block_hi)
        _tick()
        bump_heartbeat(
            km
        )  # per-block commit boundary → keep the System dot alive through a long window
        if advanced <= block_lo:  # forward-progress guard (advance is always > block_lo)
            break
        block_lo = advanced
    return fetched


def _despike_block(km, server_id, device, lo_naive, hi_naive, advance_cursor=True):
    """Despike + advance backfill_at for ONE [lo, hi) block in a single commit; returns the
    naive-UTC time backfill_at was advanced to (= hi, or an open excursion's start). The
    despike reads a DESPIKE_LOOKBACK_S warm-up (the prior committed tail reconstructs the
    dwell machine) and a BACKFILL_LEADOUT_S lead-out (the next block's raw — already
    upserted — or, for the fetch window's final block, empty so an open excursion defers to
    the next chunk) around [lo, hi) from km_positions, so the windowed verdict equals a
    single pass. Only still-pending rows in [lo, hi) below the cutoff are committed.
    advance_cursor=False for demand-path span despikes (run_fetch): a recovery job over
    the recent past must not fast-forward a mid-sweep backfill cursor past unswept
    history."""
    lo_t = lo_naive.replace(tzinfo=timezone.utc).timestamp()
    hi_t = hi_naive.replace(tzinfo=timezone.utc).timestamp()
    advance_to = hi_naive
    with km.cursor() as cur:
        # despike window: warm-up [lo-lookback, lo) + block [lo, hi) + lead-out [hi, hi+horizon)
        cur.execute(
            """SELECT id, EXTRACT(EPOCH FROM fixtime), lon, lat, speed, accuracy, is_spike
               FROM km_positions
               WHERE server_id=%s AND deviceid=%s
                 AND fixtime >= to_timestamp(%s) AND fixtime < to_timestamp(%s)
               ORDER BY fixtime, id""",
            (server_id, device, lo_t - DESPIKE_LOOKBACK_S, hi_t + BACKFILL_LEADOUT_S),
        )
        src = cur.fetchall()
        if len(src) >= 2:
            pts = [_dpoint(r) for r in src]
            pending = {r[0] for r in src if r[6] is None}  # is_spike IS NULL = not yet resolved
            res = despike(pts, _despike_cfg)
            reason_by_id = {p.id: reason for p, reason in res.rejects}
            cutoff = hi_t
            open_t0 = res.unresolved_t0
            # Advance ONLY over resolved data. An open excursion at the block end defers to
            # the next block/chunk, which re-loads from the excursion START and resolves it
            # with the continuation — so backfill_at moves to that start, never skipping it.
            # (A trailing data gap can put the start far below hi; advancing to hi would
            # strand those rows as NULL forever.) If the start is at/before this block's lo,
            # re-loading cannot help — a gap wider than the block — so commit despike's
            # conservative end-of-data keep and advance to hi to guarantee forward progress.
            if open_t0 is not None and open_t0 > lo_t:
                cutoff = open_t0
                advance_to = datetime.fromtimestamp(open_t0, timezone.utc).replace(tzinfo=None)
            commit = [p.id for p in pts if p.id in pending and p.t < cutoff]
            clean_ids = [pid for pid in commit if pid not in reason_by_id]
            spike_ids = [pid for pid in commit if pid in reason_by_id]
            if clean_ids:
                cur.execute(
                    "UPDATE km_positions SET is_spike=false WHERE server_id=%s AND deviceid=%s "
                    "AND id = ANY(%s) AND is_spike IS NULL",
                    (server_id, device, clean_ids),
                )
            if spike_ids:
                cur.execute(
                    "UPDATE km_positions SET is_spike=true WHERE server_id=%s AND deviceid=%s "
                    "AND id = ANY(%s) AND is_spike IS NULL",
                    (server_id, device, spike_ids),
                )
        # GREATEST: a stall-evicted zombie chunk committing late must not drag the cursor
        # back below where the live front advanced it. The grow rewind (_resolve_cursor)
        # stays a plain overwrite — it's the one intentional backward write and never
        # overlaps a running chunk.
        if advance_cursor:
            cur.execute(
                "UPDATE km_loader_state "
                "SET backfill_at=GREATEST(COALESCE(backfill_at, %s), %s), updated_at=now() "
                "WHERE server_id=%s AND deviceid=%s",
                (advance_to, advance_to, server_id, device),
            )
    km.commit()
    return advance_to


# ── per-device catch-up (forward sweep cursor + derived grow) ──────────────────────
#
# One mode: catch up. A device's wanted coverage is [effective_floor, target]:
#   effective_floor = max(window_start, real_low); window_start = now−window (now-window)
#                     or real_low (now-all); real_low = the cached reports/summary earliest.
#   target          = km_devices.last_fixtime — the device's last KNOWN point, kept fresh by
#                     the webservice device-freshness poller (NOT the loader). An offline
#                     device has a stable old target, so the sweep stops there.
# The forward cursor (km_loader_state.backfill_at) advances effective_floor→target a chunk at
# a time via _backfill_chunk (inline despike, steps past empty gaps — a derived MAX/MIN edge
# cannot). behind = cursor < target. The BACKWARD edge is derived (MIN(fixtime)): a grow
# (effective_floor < MIN) resets the cursor to re-sweep the new lower range; a shrink is the
# loader's trim_windows drop-on-shrink — together they replace the old swept_floor/clamp
# machinery. Live positions come from the Traccar WS relay, not here.


def catch_up_target(km, server_id, device):
    """(target, priority): the device's last known point (km_devices.last_fixtime →
    naive UTC) and its high-priority flag. (None, prio) when last_fixtime is unknown."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT last_fixtime, priority FROM km_devices WHERE server_id=%s AND device_id=%s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    prio = bool(row[1]) if row else False
    if not row or row[0] is None:
        return None, prio
    return _to_naive(row[0]), prio


def coverage_floor(km, conn, device, now_aware):
    """Lower bound of wanted coverage: now−window for now-window, the device's real earliest
    (real_low) for now-all. None if a now-all device has no data in Traccar."""
    cov = coverage_window(km, conn["server_id"], device)
    if cov is not None:
        return _to_naive(now_aware - cov)
    return ensure_real_low(km, conn, device)


def _resolve_cursor(km, server_id, device, window_start, real_low):
    """The forward sweep cursor (km_loader_state.backfill_at), computed + persisted. ONE
    cursor sweeps effective_floor → target a chunk at a time, stepping past empty gaps
    (advanced in _despike_block) — a purely derived MAX/MIN edge cannot, so a dormant
    >FETCH_WINDOW gap would stall it. effective_floor = max(window_start, real_low): never
    below the device's real earliest, so a now-window floor predating the device's data does
    not re-trigger a grow on the empty range below it (the old swept_floor stall guard, now
    explicit).
      - unarmed (NULL backfill_at): start at the despiked frontier (a device already loaded
        under the old model is caught up there — no needless re-sweep) else effective_floor.
      - grow (effective_floor < MIN(fixtime) AND effective_floor < grow_floor): coverage
        reaches below the loaded block AND below every floor already swept from — reset to
        effective_floor and re-sweep the newly-included lower range (idempotent over the
        already-loaded middle; grow is a rare manual toggle). grow_floor makes this
        edge-triggered: when the floor sits inside a data gap, the re-sweep inserts nothing,
        MIN never drops to the floor, and a level-triggered check would re-fire every tick
        forever (the 2%↔4% backfill-bar oscillation). drop-on-shrink keeps the buffer
        contiguous above the gap, so MIN stays the true bottom of the LOADED block.
    Shrink needs no clamp here: trim_windows drops below window_start, MIN rises, and this
    forward cursor (near target) is untouched."""
    st = load_state(km, server_id, device)
    floor = window_start if real_low is None else max(window_start, real_low)
    cursor = st["backfill_at"] if (st and st["backfill_at"] is not None) else None
    if cursor is None:
        cursor = st["despiked_fixtime"] if (st and st["despiked_fixtime"] is not None) else floor
    plo, _ = position_extent(km, server_id, device)
    grow_floor = st["grow_floor"] if st else None
    if plo is not None and floor < plo and (grow_floor is None or floor < grow_floor):
        cursor = floor  # grow: re-include the range below MIN (once per coverage widening)
    # A bottom sweep launched from the floor (grow, or a fresh device arming there)
    # stamps grow_floor; mid-sweep resolves leave it untouched (NULL param).
    launched_floor = floor if cursor == floor else None
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_loader_state (server_id, deviceid, backfill_at, grow_floor, updated_at)
               VALUES (%s,%s,%s,%s, now())
               ON CONFLICT (server_id, deviceid)
               DO UPDATE SET backfill_at = EXCLUDED.backfill_at,
                             grow_floor = CASE
                               WHEN EXCLUDED.grow_floor IS NULL THEN km_loader_state.grow_floor
                               ELSE LEAST(COALESCE(km_loader_state.grow_floor, EXCLUDED.grow_floor),
                                          EXCLUDED.grow_floor)
                             END,
                             updated_at = now()""",
            (server_id, device, cursor, launched_floor),
        )
    km.commit()
    return cursor


def catch_up_status(km, conn, device, now_aware):
    """(cursor, target, priority) for the scheduler — derived from the data + the device's
    declared coverage. (None, None, prio) = nothing to do (target unknown — the poller hasn't
    run; or a now-all device with no data). The forward sweep cursor is resolved against
    window_start (coverage floor) and real_low (the device's real earliest, so a grow does not
    chase an empty range below the device's data)."""
    server_id = conn["server_id"]
    target, prio = catch_up_target(km, server_id, device)
    if target is None:
        return None, None, prio
    real_low = ensure_real_low(km, conn, device)
    window_start = coverage_floor(km, conn, device, now_aware)
    if window_start is None:
        return None, None, prio
    cursor = _resolve_cursor(km, server_id, device, window_start, real_low)
    return cursor, target, prio


def update_despiked_frontier(km, server_id, device):
    """Publish the resolved frontier: km_loader_state.despiked_fixtime/_id = the device's
    max (is_spike IS NOT NULL) fixtime. The catch-up chunk despikes inline, so consumers
    (pruner: is_spike=false AND id <= despiked_id) only see the rows once this advances."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT max(fixtime) FROM km_positions "
            "WHERE server_id=%s AND deviceid=%s AND is_spike IS NOT NULL",
            (server_id, device),
        )
        dfix = cur.fetchone()[0]
        if dfix is None:
            km.commit()
            return
        cur.execute(
            "SELECT max(id) FROM km_positions WHERE server_id=%s AND deviceid=%s "
            "AND is_spike IS NOT NULL AND fixtime=%s",
            (server_id, device, dfix),
        )
        did = cur.fetchone()[0] or 0
        cur.execute(
            """INSERT INTO km_loader_state (server_id, deviceid, despiked_fixtime, despiked_id, updated_at)
               VALUES (%s,%s,%s,%s, now())
               ON CONFLICT (server_id, deviceid) DO UPDATE SET
                 despiked_fixtime = GREATEST(COALESCE(km_loader_state.despiked_fixtime,'-infinity'::timestamp), EXCLUDED.despiked_fixtime),
                 despiked_id = CASE WHEN EXCLUDED.despiked_fixtime >= COALESCE(km_loader_state.despiked_fixtime,'-infinity'::timestamp)
                                    THEN EXCLUDED.despiked_id ELSE km_loader_state.despiked_id END,
                 updated_at = now()""",
            (server_id, device, dfix, did),
        )
    km.commit()


def late_pending_span(km, server_id, device):
    """(lo, hi) naive fixtime bounds of pending rows that sit below the resolved frontier
    (late uploads: older than rows already despiked), or None. despike_device only commits
    ids above the frontier, so these need the fixtime-block path."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT min(fixtime), max(fixtime) FROM km_positions WHERE server_id=%s AND deviceid=%s "
            "AND is_spike IS NULL AND fixtime < (SELECT max(fixtime) FROM km_positions "
            "WHERE server_id=%s AND deviceid=%s AND is_spike IS NOT NULL)",
            (server_id, device, server_id, device),
        )
        lo, hi = cur.fetchone()
    km.commit()
    return (lo, hi) if lo is not None else None


def touch_last_fixtime(km, server_id, device):
    """km_devices.last_fixtime = newest stored fix, only ever forward (NULL = -infinity).
    Push receivers do not write it per request (a row lock per device would serialise
    concurrent requests), so it lags by up to one tick."""
    with km.cursor() as cur:
        cur.execute(
            """UPDATE km_devices d SET last_fixtime = sub.m
               FROM (SELECT max(fixtime) AT TIME ZONE 'UTC' AS m FROM km_positions
                     WHERE server_id=%s AND deviceid=%s) sub
               WHERE d.server_id=%s AND d.device_id=%s AND sub.m IS NOT NULL
                 AND sub.m > COALESCE(d.last_fixtime, '-infinity'::timestamptz)""",
            (server_id, device, server_id, device),
        )
    km.commit()


def push_chunk(km, server_id, device, now_ts):
    """Housekeeping for one push device: despike pending rows past the frontier, then the
    late rows below it (ids are epoch ms, so a late upload sorts under the frontier), publish
    the frontier, move last_fixtime forward. Returns rows resolved by the forward despike
    (late-block rows are not counted)."""
    deadline = time.monotonic() + BACKFILL_DRAIN_S  # one budget shared by both passes
    clean, spikes = despike_device(km, server_id, device, now_ts, budget_s=BACKFILL_DRAIN_S)
    left = deadline - time.monotonic()
    span = late_pending_span(km, server_id, device) if left > 0 else None
    if span:
        _despike_pending_blocks(
            km,
            server_id,
            device,
            span[0].replace(tzinfo=timezone.utc),
            (span[1] + timedelta(seconds=1)).replace(tzinfo=timezone.utc),
            budget_s=left,
        )
    update_despiked_frontier(km, server_id, device)
    touch_last_fixtime(km, server_id, device)
    return clean + spikes


def catch_up_chunk(km, conn, device, now_ts, cursor, target):
    """Load + inline-despike ONE chunk [cursor, min(cursor+window, target)] and advance
    the cursor (reuses _backfill_chunk: one fetch, per-block despike/commit — crash-safe
    per block, despike warm-up/lead-out, advances past empty gaps), then publish the
    despiked frontier. Returns rows loaded."""
    server_id = conn["server_id"]
    hi = min(cursor + FETCH_WINDOW, target)
    n = _backfill_chunk(km, conn, device, cursor, hi)
    update_despiked_frontier(km, server_id, device)  # publish the resolved frontier for consumers
    return n


# Parallel catch-up. Devices are independent (per-device km_loader_state cursor, GREATEST-
# merged; upsert ON CONFLICT DO NOTHING), so run one device per worker across cores. Default
# cpu-2: the measured ceiling is Traccar/link bandwidth at ~10x a single despike core, i.e.
# about this many workers on a typical box. Override with KM_LOADER_WORKERS.
LOADER_WORKERS = int(os.environ.get("KM_LOADER_WORKERS", "0")) or max(1, (os.cpu_count() or 2) - 2)
# mp.Pool loses a task silently if its worker dies mid-chunk (OOM kill): the AsyncResult
# never completes. Evict such an entry after this long; the durable cursor re-queues the
# device on the next scan and the idempotent upsert absorbs any double-fetch.
CHUNK_STALL_S = float(os.environ.get("KM_LOADER_CHUNK_STALL_S", 900))


def _worker_init():
    """spawn re-imports this module in each worker, re-running the module-level
    signal.signal() registration — a worker then CATCHES the pool's terminate signal
    ('stopping after current unit of work') and never exits, wedging pool.join().
    Workers get the OS default; stopping is the parent's job."""
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)


_pool = None  # persistent spawn pool — created once, reused every tick
_in_flight = {}  # (server_id, device) -> (AsyncResult, conn, tier, dispatched_monotonic)
_evicted = {}  # (server_id, device) -> (AsyncResult, evicted_monotonic) — see _reap_evicted
_last_served = {}  # (server_id, device) -> last dispatch monotonic (cross-pass rotation)


def _busy():
    """Busy slots for the heartbeat: how many units run, of how many slots, the oldest's age
    and the limit after which it counts as stalled (the panel's "Workers" row). An evicted
    unit still holds its slot; its age counts from its dispatch."""
    now = time.monotonic()
    ages = [now - v[3] for v in _in_flight.values()]
    ages += [now - t0 + CHUNK_STALL_S for _, t0 in _evicted.values()]
    return {
        "busy": len(ages),
        "slots": LOADER_WORKERS,
        "oldest_s": round(max(ages, default=0)),
        "stall_s": CHUNK_STALL_S,
    }


def _reap_evicted():
    """Tombstones for stall-evicted chunks. Eviction frees the dispatch slot, it does NOT
    stop the worker — re-dispatching the device would put two workers on one cursor
    (backfill_at churn, duplicate fetches). The unit stays blocked (scan skips it, slot
    accounting counts it) until the AsyncResult lands (result discarded — its state writes
    are already committed) or a second CHUNK_STALL_S passes (worker presumed dead: the
    lost-task case the eviction exists for)."""
    now_mono = time.monotonic()
    for u, (ar, t0) in list(_evicted.items()):
        if ar.ready():
            del _evicted[u]
        elif now_mono - t0 > CHUNK_STALL_S:
            log.error(f"{u[0]}/{u[1]}: evicted chunk never returned — presumed lost, unblocking")
            del _evicted[u]


def _get_pool():
    global _pool
    if _pool is None:
        # maxtasksperchild: a 7-day fetch peaks tens of MB in a worker; recycling after
        # N chunks returns that RSS instead of pinning it in an immortal process.
        _pool = mp.get_context("spawn").Pool(
            LOADER_WORKERS, initializer=_worker_init, maxtasksperchild=64
        )
    return _pool


def _drain_in_flight(km):
    """Block until no catch-up chunk is in flight — a loader.fetch job must not race a
    chunk on the same device (cursor merge keeps it safe, but the job's range accounting
    would be off). Bounded: a chunk is one fetch+despike. Waits out evicted-but-possibly-
    running chunks too (tombstones self-expire in _reap_evicted) — eviction frees the
    slot, it doesn't stop the worker, and the job must not race a zombie either."""
    last_beat = time.monotonic()
    while (_in_flight or _evicted) and not _stop:
        for u in [u for u, (ar, *_r) in _in_flight.items() if ar.ready()]:
            ar = _in_flight.pop(u)[0]
            try:
                (server_id, _d), _rows, *_rest, err = ar.get()
                if err == "err401":
                    note_auth(km, server_id, False)
            except Exception:  # noqa: BLE001 — draining; the worker already logged
                pass
        now_mono = time.monotonic()
        for u, (ar, *_r, t0) in list(_in_flight.items()):
            if now_mono - t0 > CHUNK_STALL_S:  # lost worker — don't wait forever
                log.error(f"{u[0]}/{u[1]}: chunk stalled >{CHUNK_STALL_S:.0f}s — evicting")
                _evicted[u] = (ar, now_mono)
                _in_flight.pop(u)
        _reap_evicted()
        if now_mono - last_beat > 5.0:  # was unconditional: ~10 commits/s on km_workers
            bump_heartbeat(km)
            last_beat = now_mono
        _tick()
        time.sleep(0.1)


# Files the webservice stored (track_import): one at a time, in a pool of their own, so
# live catch-up never waits for one and a file that ends its worker ends nothing else.
_import_pool = None
_import_task = None  # (AsyncResult, file id)


def import_tick(km):
    """Start the next waiting file, or end one whose worker has gone quiet."""
    global _import_pool, _import_task
    if _import_task is not None:
        result, file_id = _import_task
        if result.ready():
            _import_task = None
        else:
            with km.cursor() as cur:
                cur.execute(
                    "SELECT now() - updated_at > make_interval(secs => %s) "
                    "FROM km_file_import WHERE id = %s",
                    (CHUNK_STALL_S, file_id),
                )
                row = cur.fetchone()
            km.commit()
            if row is None or row[0]:
                # no word for this long, or the file was deleted: a lost worker
                _import_pool.terminate()
                _import_pool = _import_task = None
                track_import.fail(km, file_id, "The loader stopped while working on this file.")
            return
    file_id = track_import.claim(km)
    if file_id is None:
        return
    if _import_pool is None:
        _import_pool = mp.get_context("spawn").Pool(1, initializer=_worker_init, maxtasksperchild=1)
    _import_task = (_import_pool.apply_async(track_import.work, (file_id,)), file_id)


def _shutdown_pool(grace_s=8.0):
    """Stop the pool inside the container's stop-grace window: give in-flight chunks a
    moment to finish (block commits are atomic — a kill only loses uncommitted work),
    then terminate. Safe only because workers run SIG_DFL (see _worker_init)."""
    global _pool, _import_pool
    if _import_pool is not None:
        _import_pool.terminate()  # the file goes back to waiting at the next start (recover)
        _import_pool = None
    if _pool is None:
        return
    deadline = time.monotonic() + grace_s
    while _in_flight and time.monotonic() < deadline:
        for u in [u for u, (ar, *_r) in _in_flight.items() if ar.ready()]:
            _in_flight.pop(u)
        time.sleep(0.1)
    _pool.terminate()
    _pool.join()
    _pool = None
    _in_flight.clear()
    _evicted.clear()


def _device_catch_up(args):
    """Pool worker: load + inline-despike ONE chunk for one device, with its OWN DB
    connection. spawn (see run_tick) = a fresh interpreter per worker, so no shared libpq
    handle. Returns (unit, rows, new_cursor, cursor, target, err) for the parent to fold in."""
    conn, device, now_ts, cursor, target, cfg = args
    use_despike_config(cfg)
    server_id = conn["server_id"]
    km = None  # connect() inside the try: a transient worker DB failure must surface as
    try:  # this unit's "err", not escape through ar.get() into main's 60 s DB-recovery path
        km = connect()
        if conn.get("push"):  # push unit: housekeeping only, cursor == target (never requeued)
            rows = push_chunk(km, server_id, device, now_ts)
            return (server_id, device), rows, cursor, cursor, target, None
        rows = catch_up_chunk(km, conn, device, now_ts, cursor, target)
        st = load_state(km, server_id, device)
        new_cursor = st["backfill_at"] if (st and st["backfill_at"] is not None) else cursor
        return (server_id, device), rows, new_cursor, cursor, target, None
    except requests.RequestException as e:
        return (server_id, device), 0, cursor, cursor, target, ("err401" if is_401(e) else "err")
    except Exception as e:  # noqa: BLE001 — one bad device must not kill the sweep
        try:
            if km is not None:
                km.rollback()
        except Exception:
            pass
        log.error(f"{server_id}/{device}: {e!r}")
        return (server_id, device), 0, cursor, cursor, target, "err"
    finally:
        try:
            if km is not None:
                km.close()
        except Exception:
            pass


def run_tick(km, now_ts):
    """Catch-up pump over the PERSISTENT pool — no tick barrier. Every free worker
    immediately takes the next behind-device's chunk (FIFO, priority tier first; a
    still-behind device re-queues at the BACK), so a heavy device holds exactly one
    worker while light devices race chunk-after-chunk to the live edge — a slow device
    never delays a fast one (the per-device interleave the control-plane doc deferred).
    One pass is bounded by BACKFILL_DRAIN_S and returns with chunks still in flight;
    the next tick folds them under a fresh now_ts and freshly scanned targets. Devices
    with a running chunk are skipped by the scan — at most one chunk per device in
    flight, because chunk N+1 starts at N's advanced cursor. Returns (rows, busy)."""
    now_aware = datetime.now(timezone.utc)
    scan = []  # (tier, server_id, device, conn, cursor, target)
    for conn in data_sources(km):
        for device in server_devices(km, conn["server_id"]):
            if _stop:
                return 0, False
            if (conn["server_id"], device) in _in_flight or (conn["server_id"], device) in _evicted:
                continue  # chunk still running (or evicted-but-maybe-running); one per device
            bump_heartbeat(km)
            try:
                cursor, target, prio = catch_up_status(km, conn, device, now_aware)
                note_auth(km, conn["server_id"], True)
                if cursor is not None:
                    _maybe_queue_recon(km, conn, device, cursor)
            except requests.RequestException as e:
                if is_401(e):
                    note_auth(km, conn["server_id"], False)
                log.warning(f"{conn['server_id']}/{device}: Traccar error {e!r} — skipping")
                continue
            except psycopg2.Error as e:
                km.rollback()
                log.error(f"{conn['server_id']}/{device}: DB error {e!r}")
                raise
            if cursor is not None and cursor < target:
                scan.append((0 if prio else 1, conn["server_id"], device, conn, cursor, target))

    # Push units (rows written by another component): housekeeping in the pool, normal tier.
    # cursor == target, so the fold's "advanced, still behind" requeue is false for them.
    pnow = _to_naive(now_aware)
    for sid, device in push_units(km):
        if _stop:
            return 0, False
        if (sid, device) in _in_flight or (sid, device) in _evicted:
            continue
        if has_pending(km, sid, device):
            scan.append((1, sid, device, {"server_id": sid, "push": True}, pnow, pnow))

    prio_q, norm_q = deque(), deque()  # dispatch queues: (conn, device, cursor, target)
    # Least-recently-served first (tier still wins). The queues are rebuilt every pass, so
    # a raw (server_id, device) sort restarts rotation at each pass boundary — with chunks
    # outlasting BACKFILL_DRAIN_S, the head of the sort order takes every freed slot and
    # tail devices starve until everyone ahead is fully caught up. _last_served persists
    # the rotation across passes; never-served units (0.0) go first.
    for tier, _sid, device, conn, cursor, target in sorted(
        scan, key=lambda w: (w[0], _last_served.get((w[1], w[2]), 0.0), w[1], w[2])
    ):
        (prio_q if tier == 0 else norm_q).append((conn, device, cursor, target))
    if not (prio_q or norm_q or _in_flight):
        return 0, False

    # spawn (not fork): no inherited libpq handle — each worker opens its own connection
    # in _device_catch_up. despiked_* is GREATEST-merged, backfill_at only advances
    # (GREATEST in _despike_block; the one legit backward write is _resolve_cursor's grow
    # rewind, which never overlaps a running chunk — the scan skips in-flight/evicted
    # devices), and the upsert is ON CONFLICT DO NOTHING, so parallel-by-device can't
    # corrupt state. Parent stays the supervisor: it folds results and heartbeats so a
    # long chunk can't mark it stale.
    pool = _get_pool()
    deadline = time.monotonic() + BACKFILL_DRAIN_S
    total = 0
    last_beat = time.monotonic()
    while not _stop:
        # evicted tombstones still occupy pool workers — count them, or every eviction
        # over-commits the pool by one and tasks queue inside it with their stall clock
        # already running (evicted before they even start, snowballing while slow)
        while (prio_q or norm_q) and len(_in_flight) + len(_evicted) < LOADER_WORKERS:
            q = prio_q if prio_q else norm_q
            conn, device, cursor, target = q.popleft()
            _last_served[(conn["server_id"], device)] = time.monotonic()
            ar = pool.apply_async(
                _device_catch_up, ((conn, device, now_ts, cursor, target, _despike_cfg),)
            )
            _in_flight[(conn["server_id"], device)] = (
                ar,
                conn,
                0 if q is prio_q else 1,
                time.monotonic(),
            )
        done = [u for u, (ar, *_r) in _in_flight.items() if ar.ready()]
        for u in done:
            ar, conn, tier, _t0 = _in_flight.pop(u)
            (server_id, device), rows, new_cursor, cur0, tgt0, err = ar.get()
            total += rows
            if err == "err401":
                note_auth(km, server_id, False)
            if err is None and cur0 < new_cursor < tgt0:  # advanced, still behind
                (prio_q if tier == 0 else norm_q).append((conn, device, new_cursor, tgt0))
        now_mono = time.monotonic()
        if done or now_mono - last_beat > 5.0:
            bump_heartbeat(km)
            last_beat = now_mono
        _tick()
        for u, (ar, *_r, t0) in list(_in_flight.items()):
            if now_mono - t0 > CHUNK_STALL_S:  # lost worker (see CHUNK_STALL_S) — evict
                log.error(f"{u[0]}/{u[1]}: chunk stalled >{CHUNK_STALL_S:.0f}s — evicting")
                _evicted[u] = (ar, now_mono)  # tombstone: block re-dispatch until it lands
                _in_flight.pop(u)
        _reap_evicted()
        if now_mono > deadline or not (_in_flight or prio_q or norm_q):
            break
        if not done:
            time.sleep(0.05)
    return total, bool(_in_flight or prio_q or norm_q)


def reap_below(km, server_id, device, cutoff_naive):
    """Delete input-cache rows older than the cutoff that the archive is known to hold. The
    pruner says what that is after each completed check of the device's archive
    (verify_archive): clean rows below verified_to that were in the cache by verified_since
    are archived. So rows older than both the cutoff and verified_to, ingested before
    verified_since, go (spikes among them too); a late row waits for the next check, and
    without those values nothing is deleted. At most REAP_CAP rows per call. Returns
    (rows deleted, the bound used) — (0, None) when nothing could be deleted."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT (state->>'verified_to')::float, (state->>'verified_since')::float "
            "FROM km_pruner_state WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    if row is None or row[0] is None or row[1] is None:
        return 0, None
    upto = min(cutoff_naive, datetime.fromtimestamp(row[0], tz=timezone.utc).replace(tzinfo=None))
    with km.cursor() as cur:
        cur.execute(
            """DELETE FROM km_positions WHERE ctid IN (
                 SELECT ctid FROM km_positions
                 WHERE server_id=%s AND deviceid=%s AND fixtime < %s
                   AND is_spike IS NOT NULL AND ingested_at < to_timestamp(%s)
                 LIMIT %s)""",
            (server_id, device, upto, row[1], REAP_CAP),
        )
        n = cur.rowcount
    km.commit()
    return n, upto


def _trim_one(km, server_id, device, cutoff_naive, push=False):
    n, upto = reap_below(km, server_id, device, cutoff_naive)
    if n and not push:  # push units have no km_loader_state row (no sweep, no grow)
        with km.cursor() as cur:
            cur.execute(
                "UPDATE km_loader_state SET grow_floor = GREATEST(COALESCE(grow_floor, %s), %s) "
                "WHERE server_id=%s AND deviceid=%s",
                (upto, upto, server_id, device),
            )
        km.commit()
    return n


def trim_windows(km):
    """Drop-on-shrink (always on): for each enabled now-window device, reap raw below the
    rolling window start minus TRIM_TRAIL (the kept trailing buffer). This keeps
    km_positions a contiguous [window_start - trail, latest] block — the keystone that
    lets the cursor stay derived (no swept_floor / clamp-jump). now-all devices
    (coverage_window NULL) keep full raw history; only the opt-in retention() caps their
    buffer. Safe by construction (reap_below drops only archived bands), so the
    warn-on-shrink is a UI nicety, not a correctness gate.

    A trim also raises grow_floor to the bound it reaped below (never lowers it), so
    grow_floor stays "the lowest floor swept from whose rows are still held": widening the
    window (or back to all) later puts the floor below it and fires exactly one grow. The
    window floor stays above that bound, so a sliding window fires none. retention() does
    not do this: a whole-history device would re-fetch what the cap reaps, forever."""
    now_naive = _to_naive(datetime.now(timezone.utc))
    total = 0
    for conn in data_sources(km):
        for device in server_devices(km, conn["server_id"]):
            if _stop:
                return total
            cov = coverage_window(km, conn["server_id"], device)
            if cov is None:
                continue
            total += _trim_one(km, conn["server_id"], device, now_naive - cov - TRIM_TRAIL)
    for sid, device in push_units(km):
        if _stop:
            return total
        cov = coverage_window(km, sid, device)
        if cov is not None:
            total += _trim_one(km, sid, device, now_naive - cov - TRIM_TRAIL, push=True)
    if total:
        log.info(f"trim_windows: reaped {total} rows below rolling window starts")
    return total


def retention(km, retention_days):
    """Opt-in buffer cap (loader.retention_enabled): reap raw older than retention_days for
    every enabled device, gated on the pruner having archived it (reap_below). For now-window
    devices this is subsumed by trim_windows (the window start is newer than the retention
    cutoff); it bounds the now-all devices' raw buffer. OFF by default — the converged model
    expresses buffer depth as the coverage window, so this is just the now-all safety cap."""
    cutoff = _to_naive(datetime.now(timezone.utc) - timedelta(days=retention_days))
    total = 0
    for conn in data_sources(km):
        for device in server_devices(km, conn["server_id"]):
            if _stop:
                break
            total += reap_below(km, conn["server_id"], device, cutoff)[0]
    for sid, device in push_units(km):
        if _stop:
            break
        total += reap_below(km, sid, device, cutoff)[0]
    if total:
        log.info(
            f"retention: reaped {total} rows (fixtime >{retention_days:.0f}d old, archived in km_pruned)"
        )


def reconcile_disabled(km):
    """OFF = kill the raw buffer (km_positions) + its cursor (km_loader_state) for every
    disabled device, so a disabled device leaves no raw data behind. KEEP km_pruned +
    km_pruner_state — the precious archive persists; re-enabling re-fetches raw and prune_gaps
    reconciles it. h3 is purged separately by the ingestor (its desired set is
    `h3_enabled AND NOT disabled`). Bounded per tick so a huge device's purge spreads over
    ticks instead of stalling one; the cursor is dropped only once the device's raw is fully
    gone (a re-enable mid-purge would otherwise resume on a half-empty buffer). Returns True
    while more raw remains to purge (busy)."""
    cap = 500000
    with km.cursor() as cur:
        # Per-device, not one table-wide join. The join form has no index to stand on
        # (km_devices.disabled isn't indexed, and the planner can't push the predicate into
        # km_positions), so it seq-scans all of km_positions EVERY tick — including the
        # steady state where the disabled devices' raw is long gone and it deletes nothing.
        # Measured (the full km_positions, one disabled device with 0 rows left):
        # the join form still cost 6.1 s per tick; keyed per device it rides the
        # (server_id, deviceid, id) index and costs 0.12 ms. The cap still bounds a tick's
        # total deletes (each device's LIMIT is what's left of it), so one huge device's
        # purge spreads over ticks as before.
        # fetchall() first: it drains the result set, so re-executing on the same cursor
        # inside the loop is safe.
        cur.execute("SELECT server_id, device_id FROM km_devices WHERE disabled")
        pos = 0
        for server_id, device_id in cur.fetchall():
            if pos >= cap:
                break
            cur.execute(
                """DELETE FROM km_positions WHERE ctid IN (
                     SELECT ctid FROM km_positions
                     WHERE server_id = %s AND deviceid = %s
                     LIMIT %s)""",
                (server_id, device_id, cap - pos),
            )
            pos += cur.rowcount
        cur.execute(
            """DELETE FROM km_loader_state ls USING km_devices d
               WHERE d.disabled AND d.server_id = ls.server_id AND d.device_id = ls.deviceid
                 AND NOT EXISTS (SELECT 1 FROM km_positions p
                                 WHERE p.server_id = ls.server_id AND p.deviceid = ls.deviceid)"""
        )
        st = cur.rowcount
    km.commit()
    if pos or st:
        log.info(
            f"reconcile_disabled: purged {pos} km_positions + {st} km_loader_state rows (disabled devices)"
        )
    return pos >= cap


# Markers whose purge this run has started (logged once per device, not per tick).
# A loader restart re-logs "started" for a purge already under way; the rows purged
# so far are unaffected (the purge itself is driven by purged_at, never by this set).
_deleted_purge_started: set = set()


def reconcile_deleted(km):
    """DELETED = purge the rows of the devices the admin deleted. The webservice's
    deleteDevice writes a km_deleted_devices marker (purged_at NULL) in one short
    transaction; this walks each such marker and deletes the device's km_positions and
    km_pruned rows in capped ctid batches — the reconcile_disabled shape and cap, per
    device keyed on the (server_id, deviceid, ...) indexes, one commit per tick, so a
    tens-of-millions-of-rows device spreads over ticks instead of stalling one. Once
    both tables are empty for a device (the emptiness predicate guards the statements),
    its km_loader_state and km_pruner_state rows go and purged_at is stamped: undo
    waits for that stamp, the list endpoint shows it. h3 is NOT touched here: deleting
    the km_devices row took the device out of the ingestor's desired set
    (h3_enabled AND NOT disabled), so the ingestor's reconcile_dropped frees its cursor
    and queues the remake of the device-blind aggregates. Logs once per device when
    its purge starts and when it ends. Returns True while work remains (busy)."""
    cap = 500000
    pending = 0  # markers this tick did not finish
    with km.cursor() as cur:
        # The webservice creates the marker table (ensureSchema); a loader that starts
        # first, or runs beside an older webservice, has nothing to purge yet.
        cur.execute("SELECT to_regclass('km_deleted_devices') IS NOT NULL")
        if not cur.fetchone()[0]:
            return False
        cur.execute(
            "SELECT server_id, device_id FROM km_deleted_devices"
            " WHERE purged_at IS NULL ORDER BY server_id, device_id"
        )
        markers = cur.fetchall()
        used = 0
        # The emptiness predicate: both big tables gone for the device. It guards the
        # cursor drops and the stamp, so they fire on the tick that empties the last
        # row even if an earlier tick already drained part of the device.
        gone = (
            "NOT EXISTS (SELECT 1 FROM km_positions p WHERE p.server_id = %s AND p.deviceid = %s)"
            " AND NOT EXISTS (SELECT 1 FROM km_pruned p WHERE p.server_id = %s AND p.deviceid = %s)"
        )
        for server_id, device_id in markers:
            if used >= cap:
                pending += 1
                continue
            key = (server_id, device_id)
            gone_args = (server_id, device_id, server_id, device_id)  # the 4 placeholders of `gone`
            if key not in _deleted_purge_started:
                _deleted_purge_started.add(key)
                log.info(f"reconcile_deleted: server={server_id} dev={device_id} purge started")
            cur.execute(
                """DELETE FROM km_positions WHERE ctid IN (
                     SELECT ctid FROM km_positions
                     WHERE server_id = %s AND deviceid = %s
                     LIMIT %s)""",
                (server_id, device_id, cap - used),
            )
            used += cur.rowcount
            cur.execute(
                """DELETE FROM km_pruned WHERE ctid IN (
                     SELECT ctid FROM km_pruned
                     WHERE server_id = %s AND deviceid = %s
                     LIMIT %s)""",
                (server_id, device_id, cap - used),
            )
            used += cur.rowcount
            for table in ("km_loader_state", "km_pruner_state"):
                cur.execute(
                    f"DELETE FROM {table} WHERE server_id = %s AND deviceid = %s AND {gone}",
                    (server_id, device_id) + gone_args,
                )
            cur.execute(
                f"""UPDATE km_deleted_devices SET purged_at = now()
                    WHERE server_id = %s AND device_id = %s AND {gone}""",
                (server_id, device_id) + gone_args,
            )
            if cur.rowcount == 1:
                _deleted_purge_started.discard(key)
                log.info(f"reconcile_deleted: server={server_id} dev={device_id} purge finished")
            else:
                pending += 1
    km.commit()
    return pending > 0


# ── jobs (loader.fetch demand path) ────────────────────────────────────────────


def claim_job(km):
    with km.cursor() as cur:
        cur.execute(
            """UPDATE km_jobs SET status='running', worker=%s, started_at=now()
               WHERE id = (SELECT id FROM km_jobs
                           WHERE kind = 'loader.fetch' AND status='queued'
                           ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id, kind, params""",
            (f"{WORKER_NAME}@{os.uname().nodename}",),
        )
        row = cur.fetchone()
    km.commit()
    return row


def job_progress(km, job_id, progress):
    """What a running job reports for the Services page (km_jobs.progress)."""
    with km.cursor() as cur:
        cur.execute("UPDATE km_jobs SET progress=%s WHERE id=%s", (json.dumps(progress), job_id))
    km.commit()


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


def late_next_window(frm_aware, to_aware, floor_aware):
    """The bottom-probe's next window: twice this job's span, directly below it,
    clamped at the coverage floor. None when the floor is reached — the probe
    stops there regardless of what the last window found."""
    new_frm = max(floor_aware, frm_aware - 2 * (to_aware - frm_aware))
    return (new_frm, frm_aware) if new_frm < frm_aware else None


def _queue_late_continuation(km, server_id, device, frm_aware, to_aware, follow=None):
    """Direct insert (no queued/running dedup: this IS the running job's own
    continuation, exactly one per completed probe round). follow=k marks top-follow
    round k (its `to` stretches to the pump cursor at run time, see run_fetch)."""
    params = {
        "device_ids": [device],
        "server_id": server_id,  # pin the probe (see queue_late_recovery)
        "from": frm_aware.isoformat(),
        "to": to_aware.isoformat(),
        "late_recovery": True,
    }
    if follow is not None:
        params["follow"] = follow
    with km.cursor() as cur:
        cur.execute(
            "INSERT INTO km_jobs (kind, params) VALUES ('loader.fetch', %s)",
            (json.dumps(params),),
        )
    km.commit()
    log.info(
        f"{server_id}/{device}: late-upload "
        f"{'probe continues' if follow is None else f'follow round {follow}'} "
        f"[{frm_aware:%Y-%m-%d %H:%M:%S} … {to_aware:%Y-%m-%d %H:%M:%S}]"
    )


def _newest_inserted(km, server_id, device, frm_aware, to_aware, job_id):
    """Fixtime (aware) of the newest row THIS job inserted in [frm, to): the burst's top
    so far. ingested_at defaults to the upsert's now(), after the claim's started_at.
    Rows the pump already held (live keepalives above the burst, the two-channel mode)
    do not count."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT max(p.fixtime) FROM km_positions p JOIN km_jobs j ON j.id = %s"
            " WHERE p.server_id=%s AND p.deviceid=%s AND p.fixtime >= %s AND p.fixtime < %s"
            "   AND p.ingested_at >= j.started_at",
            (job_id, server_id, device, _to_naive(frm_aware), _to_naive(to_aware)),
        )
        top = cur.fetchone()[0]
    km.commit()
    return top.replace(tzinfo=timezone.utc) if top is not None else None


def run_fetch(km, job_id, params, now_ts):
    """loader.fetch {device_ids?, from?, to?, full_history?, late_recovery?}: page
    the range into km_positions across all enabled connections, despike, finish.
    done = go-ahead. late_recovery jobs are one round of the exponential
    bottom-probe: landing NEW rows means the burst may extend deeper, so queue
    one continuation window below this one (see the late-arrival config block).
    Detector-origin jobs (params.follow) also follow the burst's top: they fetch up to
    the pump cursor and, when they land rows, queue the next follow round."""
    want = set(params.get("device_ids") or [])
    late = bool(params.get("late_recovery"))
    # Top-follow round: None = not following, 0 = the detector's job, k = follow round k.
    follow = params.get("follow") if late else None
    srv = params.get("server_id")  # late_recovery jobs pin their connection (numeric
    # device ids are shared across servers); absent = every connection, as before
    to_aware = (
        _parse_fixtime(params["to"]).astimezone(timezone.utc)
        if params.get("to")
        else datetime.now(timezone.utc)
    )
    if params.get("from"):
        frm_aware = _parse_fixtime(params["from"]).astimezone(timezone.utc)
    elif params.get("full_history"):
        frm_aware = datetime(2000, 1, 1, tzinfo=timezone.utc)
    else:
        frm_aware = to_aware - timedelta(days=SEED_DAYS)

    total = 0
    units = [
        (conn, device)
        for conn in data_sources(km)
        if srv is None or conn["server_id"] == srv
        for device in server_devices(km, conn["server_id"])
        if not want or device in want
    ]
    for i, (conn, device) in enumerate(units):
        if _stop or job_cancelled(km, job_id):
            return "cancelled", {"inserted": total}
        _tick()
        # The whole history starts at the device's first position, where the loader knows
        # it, not at the year 2000: every empty week before it is a Traccar request.
        dev_frm = frm_aware
        if params.get("full_history") and not params.get("from"):
            st = load_state(km, conn["server_id"], device)
            if st and st["earliest_fixtime"] is not None:
                dev_frm = max(frm_aware, st["earliest_fixtime"].replace(tzinfo=timezone.utc))
        hi_aware = to_aware
        if follow is not None:
            # A follow job covers up to where the pump cursor stands NOW: every fixtime
            # below it that has not arrived yet is the hole being followed.
            st = load_state(km, conn["server_id"], device)
            if st and st["backfill_at"] is not None:
                hi_aware = max(to_aware, st["backfill_at"].replace(tzinfo=timezone.utc))
        span = max((hi_aware - dev_frm).total_seconds(), 1.0)

        def step(lo, i=i, dev_frm=dev_frm, span=span, device=device):
            # The share done, over all devices of the job, for the Services page; and a
            # cancel takes effect within the device, not only after it.
            done = (i + (lo - dev_frm).total_seconds() / span) / len(units)
            job_progress(km, job_id, {"pct": int(100 * done), "device": device})
            beat(km)  # a job longer than 3 ticks must not read "not responding"
            return not job_cancelled(km, job_id)

        before = _count_window(km, conn["server_id"], device, dev_frm, hi_aware) if late else 0
        inserted = fetch_range(km, conn, device, dev_frm, hi_aware, step=step)
        if inserted:
            # A demand fetch can land rows below the id frontier (late upload:
            # receive-ordered ids, old fixtimes). The frontier queue commits only
            # id > max(resolved id), so resolve the fetched span by fixtime.
            _despike_pending_blocks(km, conn["server_id"], device, frm_aware, hi_aware)
        despike_device(km, conn["server_id"], device, now_ts)
        total += inserted
        if late:
            new_rows = _count_window(km, conn["server_id"], device, dev_frm, hi_aware) - before
            if follow is not None and new_rows > 0:
                # The flush may still be running: follow it from the newest row this
                # round recovered (everything below it has arrived, fixtime order).
                top = _newest_inserted(km, conn["server_id"], device, dev_frm, hi_aware, job_id)
                _queue_late_continuation(
                    km, conn["server_id"], device, top or dev_frm, hi_aware, follow + 1
                )
            # Rows this fetch added below the archive's beads are a gap holding more
            # rows than its bead claims: the pruner's archive check re-prunes it.
            # Probe floor = the HIGHER of retention and the device's coverage floor:
            # for a window-coverage device the retention floor alone let the probe
            # descend through all of Traccar history below its coverage — rows trim
            # then re-deleted, refetched again on the next incident.
            now_aware = datetime.now(timezone.utc)
            floor_aware = now_aware - timedelta(days=RETENTION_DAYS)
            cov_floor = coverage_floor(km, conn, device, now_aware)
            if cov_floor is not None:
                floor_aware = max(floor_aware, cov_floor.replace(tzinfo=timezone.utc))
            # The bottom-probe seeds from the queued span, never from a follow round:
            # those sit on top of rows this chain already recovered.
            probe_down = new_rows > 0 and not follow  # None or 0
            nxt = late_next_window(frm_aware, to_aware, floor_aware) if probe_down else None
            if nxt:
                _queue_late_continuation(km, conn["server_id"], device, *nxt)
    return "done", {"inserted": total}


def _count_window(km, server_id, device, frm_aware, to_aware):
    with km.cursor() as cur:
        cur.execute(
            "SELECT count(*) FROM km_positions WHERE server_id=%s AND deviceid=%s"
            " AND fixtime >= %s AND fixtime < %s",
            (server_id, device, _to_naive(frm_aware), _to_naive(to_aware)),
        )
        n = cur.fetchone()[0]
    km.commit()
    return n


def _despike_pending_blocks(km, server_id, device, frm_aware, to_aware, budget_s=None):
    """Fixtime-window despike of every PROCESS_BLOCK in [frm, to) that still has
    unresolved rows — the demand-path counterpart of the frontier queue, able to
    reach a backfilled burst whose Traccar ids sit below the already-resolved
    frontier. Blocks with no pending rows are skipped up front, so a full_history
    job doesn't walk years of empty windows. budget_s (None = unbounded) stops starting
    new blocks once spent."""
    deadline = None if budget_s is None else time.monotonic() + budget_s
    step = PROCESS_BLOCK.total_seconds()
    with km.cursor() as cur:
        cur.execute(
            """SELECT DISTINCT floor(EXTRACT(EPOCH FROM fixtime) / %s)::bigint
               FROM km_positions
               WHERE server_id=%s AND deviceid=%s AND is_spike IS NULL
                 AND fixtime >= %s AND fixtime < %s""",
            (step, server_id, device, _to_naive(frm_aware), _to_naive(to_aware)),
        )
        blocks = sorted(r[0] for r in cur.fetchall())
    km.commit()
    for b in blocks:
        if _stop or _out_of_budget(deadline):
            break
        lo = datetime.fromtimestamp(b * step, timezone.utc).replace(tzinfo=None)
        hi = lo + PROCESS_BLOCK
        # Drain the block like _backfill_chunk. _despike_block returns an open excursion's
        # START when it can't resolve the block tail; the demand path has no next-block loop
        # to re-load those rows, so beyond DESPIKE_LOOKBACK_S of the next populated block they
        # strand NULL forever. Re-enter from that start (the continuation is now in the
        # lead-out) until the block closes or stops progressing.
        while lo < hi and not _stop and not _out_of_budget(deadline):
            advance = _despike_block(km, server_id, device, lo, hi, advance_cursor=False)
            _tick()
            if advance <= lo:  # no forward progress (excursion start at/before lo)
                break
            lo = advance


# ── jobs (loader.recheck: the filter applied again to the stored positions) ────
#
# Changed settings reach positions checked from then on; this job takes the stored ones.
# It runs a slice per pass of the main loop, newest PROCESS_BLOCK first, so that loading
# goes on beside it; its place is km_jobs.progress, so a restart goes on from there.

# Rows read past a piece's lead-out: what closes a way out still open at its end.
RECHECK_TAIL_ROWS = 200

RECHECK_ROWS_SQL = (
    "SELECT id, EXTRACT(EPOCH FROM fixtime), lon, lat, speed, accuracy, is_spike "
    "FROM km_positions WHERE server_id=%s AND deviceid=%s AND fixtime >= %s "
)


def recheck_edge(despiked, now):
    """Fixtimes before this may be rewritten (both naive UTC). Nearer the live edge a
    verdict still waits for fixes to come, and is the normal run's; a device silent for
    DEFER_MAX_S gets no more, so all its checked rows are final."""
    if (now - despiked).total_seconds() > DEFER_MAX_S:
        return despiked + timedelta(seconds=1)
    return despiked - timedelta(seconds=BACKFILL_LEADOUT_S)


def _recheck_bounds(km, server_id, device, from_naive, now):
    """[floor, top) of a device's rows to check, naive UTC; None without any."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT despiked_fixtime FROM km_loader_state WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        row = cur.fetchone()
        cur.execute(
            "SELECT min(fixtime) FROM km_positions WHERE server_id=%s AND deviceid=%s",
            (server_id, device),
        )
        first = cur.fetchone()[0]
        if not row or row[0] is None or first is None:
            return None
        # Where the archive holds older rows than the cache, the first hour has lost
        # the context its verdicts were made with: it stays as it is.
        cur.execute(
            "SELECT 1 FROM km_pruned WHERE server_id=%s AND deviceid=%s AND fixtime < %s LIMIT 1",
            (server_id, device, first),
        )
        floor = first + timedelta(seconds=DESPIKE_LOOKBACK_S) if cur.fetchone() else first
    if from_naive is not None:
        floor = max(floor, from_naive)
    top = recheck_edge(row[0], now)
    return (floor, top) if floor < top else None


def _recheck_piece(cur, server_id, device, lo, hi):
    """Despike [lo, hi) with its context and write is_spike where the answer differs.
    Pending rows stay the normal run's. Returns (checked, dropped, restored, the earliest
    fixtime epoch that changed or None)."""
    lead_out = hi + timedelta(seconds=BACKFILL_LEADOUT_S)
    cur.execute(
        RECHECK_ROWS_SQL + "AND fixtime < %s ORDER BY fixtime, id",
        (server_id, device, lo - timedelta(seconds=DESPIKE_LOOKBACK_S), lead_out),
    )
    src = cur.fetchall()
    cur.execute(
        RECHECK_ROWS_SQL + "ORDER BY fixtime, id LIMIT %s",
        (server_id, device, lead_out, RECHECK_TAIL_ROWS),
    )
    src += cur.fetchall()
    res = despike([_dpoint(r) for r in src], _despike_cfg)
    spikes = {p.id for p, _reason in res.rejects}
    lo_t = lo.replace(tzinfo=timezone.utc).timestamp()
    cutoff = hi.replace(tzinfo=timezone.utc).timestamp()
    # no verdict on a way out whose end was not read
    if res.unresolved_t0 is not None:
        cutoff = min(cutoff, res.unresolved_t0)
    done = [r for r in src if r[6] is not None and lo_t <= float(r[1]) < cutoff]
    drop = [r for r in done if not r[6] and r[0] in spikes]
    restore = [r for r in done if r[6] and r[0] not in spikes]
    for rows, verdict in ((drop, True), (restore, False)):
        if rows:
            cur.execute(
                "UPDATE km_positions SET is_spike=%s WHERE server_id=%s AND deviceid=%s "
                "AND id = ANY(%s) AND is_spike = %s",
                (verdict, server_id, device, [r[0] for r in rows], not verdict),
            )
    first = min((float(r[1]) for r in drop + restore), default=None)
    return len(done), len(drop), len(restore), first


def _recheck_start(km, params):
    want = set(params.get("device_ids") or [])
    with km.cursor() as cur:
        cur.execute(
            "SELECT server_id, deviceid FROM km_loader_state "
            "WHERE despiked_fixtime IS NOT NULL ORDER BY server_id, deviceid"
        )
        todo = [list(r) for r in cur.fetchall() if not want or r[1] in want]
    return {
        "todo": todo,
        "of": len(todo),
        "at": None,  # [floor, top, hi] of todo[0], epochs
        "checked": 0,
        "dropped": 0,
        "restored": 0,
        "changed": [],  # [server_id, device, earliest changed epoch]
    }


def _utc_naive(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).replace(tzinfo=None)


def _utc_epoch(naive):
    return naive.replace(tzinfo=timezone.utc).timestamp()


def _recheck_step(km, state, params):
    """One piece of the first device still to do, or that device's end. Not committed."""
    server_id, device = state["todo"][0]
    if state["at"] is None:
        since = params.get("from_fixtime")
        bounds = _recheck_bounds(
            km,
            server_id,
            device,
            None if since is None else _utc_naive(float(since)),
            _utc_naive(time.time()),
        )
        if bounds is None:
            state["todo"].pop(0)
            return
        floor, top = (_utc_epoch(b) for b in bounds)
        state["at"] = [floor, top, top]
    floor, top, hi = state["at"]
    with km.cursor() as cur:
        # the newest row left, so that a gap of any length is one step
        cur.execute(
            "SELECT max(fixtime) FROM km_positions WHERE server_id=%s AND deviceid=%s "
            "AND fixtime >= %s AND fixtime < %s",
            (server_id, device, _utc_naive(floor), _utc_naive(hi)),
        )
        newest = cur.fetchone()[0]
        if newest is None:
            state["todo"].pop(0)
            state["at"] = None
            return
        block = PROCESS_BLOCK.total_seconds()
        lo = max(floor, _utc_epoch(newest) // block * block)
        checked, dropped, restored, first = _recheck_piece(
            cur, server_id, device, _utc_naive(lo), _utc_naive(hi)
        )
    state["checked"] += checked
    state["dropped"] += dropped
    state["restored"] += restored
    if first is not None:
        entry = next((c for c in state["changed"] if c[:2] == [server_id, device]), None)
        if entry is None:
            state["changed"].append([server_id, device, first])
        else:
            entry[2] = min(entry[2], first)
    state["at"] = [floor, top, lo]


def _recheck_pct(state):
    if not state["of"]:
        return 100
    share = 0.0
    if state["at"]:
        floor, top, hi = state["at"]
        share = (top - hi) / (top - floor)
    return int(100 * (state["of"] - len(state["todo"]) + share) / state["of"])


def _recheck_finish(km, job_id, status, state, extra=None):
    """The job's end, and the prune of what it changed, in one commit."""
    changed = state.get("changed") or []
    if changed:
        params = {
            "device_ids": sorted({c[1] for c in changed}),
            "from_fixtime": int(min(c[2] for c in changed)),
        }
        with km.cursor() as cur:
            cur.execute(
                "INSERT INTO km_jobs (kind, params) VALUES ('pruner.backfill', %s)",
                (json.dumps(params),),
            )
    result = {k: state.get(k, 0) for k in ("checked", "dropped", "restored")}
    finish_job(km, job_id, status, {**result, **(extra or {})})
    log.info(f"Job #{job_id} {status}: {result}")


def recheck_tick(km, budget_s):
    """Work on the oldest loader.recheck job for up to budget_s. True while it has more."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT id, status, params, progress FROM km_jobs WHERE kind = 'loader.recheck' "
            "AND status IN ('queued', 'running', 'cancel_requested') "
            "ORDER BY status = 'queued', id LIMIT 1"
        )
        job = cur.fetchone()
        if job and job[1] == "queued":
            cur.execute(
                "UPDATE km_jobs SET status='running', worker=%s, started_at=now() "
                "WHERE id=%s AND status='queued'",
                (f"{WORKER_NAME}@{os.uname().nodename}", job[0]),
            )
    km.commit()
    if not job:
        return False
    job_id, status, params, progress = job
    state = (progress or {}).get("recheck")
    deadline = time.monotonic() + budget_s
    try:
        if state is None:
            state = _recheck_start(km, params)
        while not _stop:
            if job_cancelled(km, job_id):
                _recheck_finish(km, job_id, "cancelled", state)
                return False
            if not state["todo"]:
                _recheck_finish(km, job_id, "done", state)
                return False
            _recheck_step(km, state, params)
            # the verdicts and the place reached in one commit: nothing is counted twice
            job_progress(km, job_id, {"pct": _recheck_pct(state), "recheck": state})
            _tick()
            beat(km)
            if time.monotonic() >= deadline:
                break
        return True
    except (psycopg2.OperationalError, psycopg2.InterfaceError):
        raise  # the connection: the main loop's to recover, the job stays running
    except Exception as e:  # noqa: BLE001 — a bad job must not kill the worker
        km.rollback()
        log.error(f"Job #{job_id} failed: {e!r}")
        with km.cursor() as cur:
            cur.execute("SELECT progress FROM km_jobs WHERE id=%s", (job_id,))
            saved = (cur.fetchone()[0] or {}).get("recheck") or {}
        _recheck_finish(km, job_id, "failed", saved, {"error": repr(e)})
        return False


# ── main loop ──────────────────────────────────────────────────────────────────


def main():
    log.info("Loader starting")
    start_health_server()
    km = connect_with_retry()
    if km is None:
        return
    bootstrap(km)
    # km_jobs is the webservice's table: on a fresh volume it may not exist yet, so the
    # reclaim runs in the loop, whose DB-error recovery retries it.
    reclaimed = False

    try:
        while not _stop:
            try:
                if not reclaimed:
                    track_import.recover(km)
                    reclaim_orphans(km)
                    reclaimed = True
                now_ts = _tick()
                settings = snapshot_settings(km)
                use_despike_config(settings["despike"])

                job = claim_job(km)
                srcs = data_sources(km)
                pushed = push_units(km)
                heartbeat(km, heartbeat_detail(settings, srcs, pushed, job))

                if job:
                    job_id, _kind, params = job
                    log.info(f"Claimed job #{job_id} loader.fetch {params}")
                    _drain_in_flight(km)  # never race a catch-up chunk on the job's devices
                    try:
                        status, result = run_fetch(km, job_id, params, now_ts)
                        finish_job(km, job_id, status, result)
                        log.info(f"Job #{job_id} {status}: {result}")
                    except Exception as e:  # noqa: BLE001 — a bad job must not kill the worker
                        km.rollback()
                        finish_job(km, job_id, "failed", {"error": repr(e)})
                        log.error(f"Job #{job_id} failed: {e!r}")
                    # Fall through to one pump pass (no `continue`): back-to-back job claims
                    # would run the N-round probe chain gapless with the live pump paused, so a
                    # second burst arriving mid-chain goes stale (LATE_RECENT_S) before any tick
                    # re-scans it. One run_tick between claims keeps the inline detector live.

                import_tick(km)
                # a slice per run, so that loading goes on beside a long check
                rechecking = recheck_tick(km, BACKFILL_DRAIN_S)
                if not (srcs or pushed):
                    # idle: no data source, no push unit. The rows of a deleted device still
                    # have to go: it may have been the only one (an import, a phone).
                    purging = reconcile_deleted(km)
                    busy = purging or rechecking
                    time.sleep(BACKFILL_BUSY_SLEEP_S if busy else settings["tick_s"])
                    continue

                t0 = time.perf_counter()
                inserted, busy = run_tick(km, now_ts)
                trim_windows(km)  # drop-on-shrink: rolling now-window trim (always on)
                purging = reconcile_disabled(km)  # OFF = kill raw + cursor for disabled devices
                purging = reconcile_deleted(km) or purging  # DELETED = purge marked devices' rows
                if settings["retention_enabled"]:
                    retention(km, settings["retention_days"])  # now-all raw-buffer cap (opt-in)
                log.info(
                    f"tick: +{inserted} positions in {(time.perf_counter() - t0) * 1000:.0f}ms"
                    + (" (catching up)" if busy else "")
                )
                busy = busy or purging or rechecking
                time.sleep(BACKFILL_BUSY_SLEEP_S if busy else settings["tick_s"])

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
        _shutdown_pool()  # always — a leaked spawn pool outlives the loop (pruner parity)

    log.info("Stopped cleanly")
    if km is not None:
        km.close()


if __name__ == "__main__":
    main()
