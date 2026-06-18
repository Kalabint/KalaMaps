#!/usr/bin/env python3
"""
kalamaps_loader — the ONLY Traccar client.

Blueprint: pruner.py (control plane — heartbeat km_workers, claim km_jobs,
snapshot km_settings, SIGTERM-graceful, DB-error recovery) and the despike
pre-pass it vendored. Where the pruner READS a Postgres source table and writes
the decimated km_pruned, the loader READS the Traccar REST API and writes the
raw copy km_positions (the 1-year rolling buffer), then despikes it in place.

Pipeline position (docs/design/contracts.md, Loader contract):

    Traccar REST API ─▶ kalamaps_loader ─▶ km_positions ─▶ {pruner, fuposta}

Steady-state loop (loader.tick_seconds, default 60):
  1. Heartbeat km_workers['loader'].
  2. Snapshot loader.% settings; loader.enabled=false → heartbeat only.
  3. Per device: fetch positions since the km_loader_state cursor (paged by
     time window — /api/positions has no native paging), upsert into
     km_positions ON CONFLICT (deviceid,id) DO NOTHING with is_spike=NULL,
     advance last_fixtime/last_id.
  4. Despike pass: classify rows newer than despiked_id but older than the
     300 s horizon (P2 needs lookahead), set is_spike, advance despiked_id —
     never past an OPEN excursion (unresolved_t0), bounded by DEFER_MAX_S.
  5. pg_notify('km_data_available', '{"deviceid":n,"max_id":N}') per batch.

Demand path — "tell the loader what you need": a consumer/admin enqueues
loader.fetch {device_ids?, from?, to?, full_history?}; the loader claims it,
pages the range in (same idempotent upsert), despikes, and sets done. That done
IS the "data available, go ahead" signal.

VERBATIM chain (open point 1, decided): speed stored in KNOTS,
fixtime as the source's naive wall-clock — NO conversion at the door — so
km_pruned (a 1:1 copy of the clean rows) keeps the legacy units the map colour
scale is calibrated for. The despike algorithm uses km/h internally; the stored
value is the raw knots. fixtime tz: REST fixTime is tz-aware (UTC); we strip the
offset and store the naive UTC wall-clock. VERIFIED against recorded
Traccar :27889 — tc_positions stores naive *UTC* (session TimeZone=Etc/UTC), so
both ends are UTC and the only tz step is dropping/re-adding the offset at the
naive↔aware boundary (no zone conversion). The pruner's epoch math relies on the
same naive-UTC-under-UTC-session convention.

Env:
    POSTGRES_HOST / PORT / USER / PASSWORD
    KM_DB                     output db (default kalamaps_db)
    LOADER_TRACCAR_API_URL    Traccar REST base (default http://traccar_server:8082/api)
    LOADER_TRACCAR_TOKEN      admin-scope service token; empty → loader idles
    LOADER_TICK_S             fallback loop tick when km_settings absent (default 60)
    LOADER_SEED_DAYS          first-touch bootstrap depth per device (default 365)
    LOADER_FETCH_WINDOW_DAYS  /api/positions paging window (default 7)
    LOADER_DESPIKE_LOOKBACK_S despike backward context window (default 3600)
    LOADER_RETENTION_DAYS     rolling-buffer depth (default 365)
"""
import json
import os
import signal
import time
import logging
from datetime import datetime, timedelta, timezone

import psycopg2
import psycopg2.extras
import requests

from despike import despike, DPoint

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("loader")

WORKER_NAME = "loader"
VERSION = "0.1.0"

PGHOST = os.environ.get("POSTGRES_HOST", "kalaMaps_postgis")
PGPORT = int(os.environ.get("POSTGRES_PORT", "5432"))
PGUSER = os.environ.get("POSTGRES_USER", "kalamaps_user")
PGPASS = os.environ.get("POSTGRES_PASSWORD", "change_me_db_password")
KM_DB = os.environ.get("KM_DB", "kalamaps_db")

TRACCAR_API = os.environ.get("LOADER_TRACCAR_API_URL", "http://traccar_server:8082/api").rstrip("/")
TRACCAR_TOKEN = os.environ.get("LOADER_TRACCAR_TOKEN", "").strip()

HORIZON_S = 300.0
DEFER_MAX_S = 86400.0
DEFAULT_TICK_S = float(os.environ.get("LOADER_TICK_S", 60))
SEED_DAYS = float(os.environ.get("LOADER_SEED_DAYS", 365))
FETCH_WINDOW = timedelta(days=float(os.environ.get("LOADER_FETCH_WINDOW_DAYS", 7)))
DESPIKE_LOOKBACK_S = float(os.environ.get("LOADER_DESPIKE_LOOKBACK_S", 3600))
RETENTION_DAYS = float(os.environ.get("LOADER_RETENTION_DAYS", 365))

# speed: stored verbatim in knots; the despike machine needs km/h — convert in
# memory only (the stored value never changes). 1 knot = 1.852 km/h.
KNOTS_TO_KMH = 1.852

SCHEMA_FILE = os.path.join(os.path.dirname(__file__), "schema.sql")

_stop = False


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — stopping after current unit of work")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def connect():
    return psycopg2.connect(host=PGHOST, port=PGPORT, user=PGUSER, password=PGPASS, dbname=KM_DB)


# ── time helpers ───────────────────────────────────────────────────────────────
# REST fixTime is tz-aware ISO (UTC); km_positions stores a NAIVE column. Both
# ends are UTC (tc_positions is naive UTC under a UTC session),
# so the only tz step is crossing the naive↔aware boundary: strip
# the offset going in, re-add UTC for the /api/positions from/to params. No zone
# conversion. If Traccar's storage tz ever changes, it changes HERE (one place).

def _parse_fixtime(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _to_naive(dt_aware):
    return dt_aware.astimezone(timezone.utc).replace(tzinfo=None)


def _to_query_iso(naive_utc):
    return naive_utc.replace(tzinfo=timezone.utc).isoformat()


# ── Traccar REST ───────────────────────────────────────────────────────────────

def _traccar(path, params=None):
    r = requests.get(
        f"{TRACCAR_API}{path}",
        params=params,
        headers={"Authorization": f"Bearer {TRACCAR_TOKEN}", "Accept": "application/json"},
        timeout=60,
    )
    r.raise_for_status()
    return r.json()


def traccar_devices():
    return [d["id"] for d in _traccar("/devices")]


def traccar_positions(device, frm_aware, to_aware):
    """Page /api/positions over [frm, to) in FETCH_WINDOW slices (the endpoint
    returns the whole range at once, so a year would be one huge response).
    Yields raw position dicts, oldest-first within each window."""
    lo = frm_aware
    while lo < to_aware:
        hi = min(lo + FETCH_WINDOW, to_aware)
        batch = _traccar("/positions", {
            "deviceId": device, "from": lo.isoformat(), "to": hi.isoformat(),
        })
        for p in batch:
            yield p
        lo = hi


# ── bootstrap / control plane (mirrors pruner.py) ──────────────────────────────

def bootstrap(km):
    with open(SCHEMA_FILE) as f:
        km.cursor().execute(f.read())
    km.commit()
    log.info("Bootstrap complete")


def snapshot_settings(km):
    with km.cursor() as cur:
        cur.execute("SELECT key, value FROM km_settings WHERE key LIKE 'loader.%%'")
        s = {k: v for k, v in cur.fetchall()}
    km.commit()
    return {
        # disabled by default: the loader needs an admin-scope Traccar token that
        # does not exist until provisioned (contract open point 4). It idles
        # (heartbeats only) until an operator sets the token AND flips this on.
        "enabled": s.get("loader.enabled", False),
        "tick_s": float(s.get("loader.tick_seconds", DEFAULT_TICK_S)),
        "retention_enabled": s.get("loader.retention_enabled", False),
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


# ── per-device state ───────────────────────────────────────────────────────────

def load_state(km, device):
    with km.cursor() as cur:
        cur.execute(
            """SELECT last_fixtime, last_id, despiked_id, history_from
               FROM km_loader_state WHERE deviceid = %s""",
            (device,),
        )
        row = cur.fetchone()
    km.commit()
    if not row:
        return None
    return {"last_fixtime": row[0], "last_id": row[1],
            "despiked_id": row[2], "history_from": row[3]}


def save_edge(km, device, max_id, max_fixtime, history_from=None):
    # GREATEST-merge so out-of-order / overlapping fetches never regress the live
    # edge. history_from is set once at seed (COALESCE keeps the earliest).
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_loader_state (deviceid, last_fixtime, last_id, history_from, updated_at)
               VALUES (%s, %s, %s, %s, now())
               ON CONFLICT (deviceid) DO UPDATE
               SET last_fixtime = GREATEST(km_loader_state.last_fixtime, EXCLUDED.last_fixtime),
                   last_id      = GREATEST(km_loader_state.last_id, EXCLUDED.last_id),
                   history_from = LEAST(
                       COALESCE(km_loader_state.history_from, EXCLUDED.history_from),
                       COALESCE(EXCLUDED.history_from, km_loader_state.history_from)),
                   updated_at = now()""",
            (device, max_fixtime, max_id or 0, history_from),
        )
    km.commit()


def save_despiked(km, device, despiked_id):
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_loader_state (deviceid, despiked_id, updated_at)
               VALUES (%s, %s, now())
               ON CONFLICT (deviceid) DO UPDATE
               SET despiked_id = GREATEST(km_loader_state.despiked_id, EXCLUDED.despiked_id),
                   updated_at = now()""",
            (device, despiked_id),
        )
    km.commit()


# ── fetch + upsert ─────────────────────────────────────────────────────────────

def _row(device, p):
    """One Traccar position dict → an INSERT tuple. Verbatim values; geom built
    from lon/lat at the door; fixtime to naive source-local; attributes as JSON
    text. Returns None for a position missing the load-bearing fields."""
    if p.get("latitude") is None or p.get("longitude") is None or not p.get("fixTime"):
        return None
    fix = _to_naive(_parse_fixtime(p["fixTime"]))
    attrs = p.get("attributes")
    return (
        p["id"], device, fix,
        p["longitude"], p["latitude"],   # → ST_MakePoint(lon, lat)
        p.get("speed"), p.get("course"), p.get("altitude"), p.get("accuracy"),
        json.dumps(attrs) if attrs is not None else None,
    )


def upsert_positions(km, device, frm_aware, to_aware):
    """Page the range and upsert. Returns (inserted_count, max_id, max_fixtime)."""
    rows = []
    for p in traccar_positions(device, frm_aware, to_aware):
        r = _row(device, p)
        if r is not None:
            rows.append(r)
    if not rows:
        return 0, None, None
    with km.cursor() as cur:
        psycopg2.extras.execute_values(
            cur,
            """INSERT INTO km_positions
                 (id, deviceid, fixtime, geom, speed, course, altitude, accuracy, attributes)
               VALUES %s
               ON CONFLICT (deviceid, id) DO NOTHING""",
            rows,
            template="(%s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s, %s, %s, %s)",
            page_size=1000,
        )
        affected = cur.rowcount
    km.commit()
    max_id = max(r[0] for r in rows)
    max_fix = max(r[2] for r in rows)
    return affected, max_id, max_fix


def notify_available(km, device, max_id):
    with km.cursor() as cur:
        cur.execute("SELECT pg_notify('km_data_available', %s)",
                    (json.dumps({"deviceid": device, "max_id": max_id}),))
    km.commit()


# ── despike pass (verdict applied in place) ────────────────────────────────────

def despike_device(km, device, now_ts):
    """Classify rows newer than despiked_id, set is_spike, advance the cursor.
    Unlike the pruner (which DROPS rejects), here flagged rows STAY with
    is_spike=true (audit/evidence) and clean rows get is_spike=false. The cursor
    never advances past an OPEN excursion (unresolved_t0) so a maybe-spike is
    never published — bounded by DEFER_MAX_S so a dead device can't stall it."""
    horizon = now_ts - HORIZON_S
    st = load_state(km, device)
    despiked_id = st["despiked_id"] if st else 0

    # context: start a lookback before the last resolved fix so the dwell window
    # has history; if nothing resolved yet, from the device's earliest row.
    with km.cursor() as cur:
        cur.execute(
            """SELECT EXTRACT(EPOCH FROM fixtime) FROM km_positions
               WHERE deviceid = %s AND id = %s""",
            (device, despiked_id),
        )
        a = cur.fetchone()
        anchor = float(a[0]) if a and a[0] is not None else None
        if anchor is None:
            cur.execute(
                "SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM km_positions WHERE deviceid = %s",
                (device,),
            )
            m = cur.fetchone()
            anchor = float(m[0]) if m and m[0] is not None else None
        if anchor is None:
            km.commit()
            return 0, 0
        cur.execute(
            """SELECT id, EXTRACT(EPOCH FROM fixtime), ST_X(geom), ST_Y(geom),
                      speed, accuracy
               FROM km_positions
               WHERE deviceid = %s AND fixtime >= to_timestamp(%s)
               ORDER BY fixtime, id""",
            (device, anchor - DESPIKE_LOOKBACK_S),
        )
        src = cur.fetchall()
    km.commit()
    if len(src) < 2:
        return 0, 0

    pts = [DPoint(r[0], float(r[1]), float(r[2]), float(r[3]),
                  (r[4] or 0.0) * KNOTS_TO_KMH, float(r[5] or 0.0)) for r in src]
    res = despike(pts)
    reject_ids = {p.id for p, _ in res.rejects}

    # cutoff: resolve only rows older than the horizon AND before any open
    # excursion. Past DEFER_MAX_S an excursion stuck open (dead device / long
    # gap) is force-resolved at the horizon so the cursor keeps progressing.
    cutoff = horizon
    open_t0 = res.unresolved_t0
    if open_t0 is not None and (horizon - open_t0) <= DEFER_MAX_S:
        cutoff = min(horizon, open_t0)

    resolved = [(p.id, p.id in reject_ids) for p in pts if p.id > despiked_id and p.t < cutoff]
    if not resolved:
        return 0, 0

    clean_ids = [pid for pid, spike in resolved if not spike]
    spike_ids = [pid for pid, spike in resolved if spike]
    with km.cursor() as cur:
        if clean_ids:
            cur.execute("UPDATE km_positions SET is_spike = false WHERE deviceid = %s AND id = ANY(%s)",
                        (device, clean_ids))
        if spike_ids:
            cur.execute("UPDATE km_positions SET is_spike = true WHERE deviceid = %s AND id = ANY(%s)",
                        (device, spike_ids))
    km.commit()

    new_despiked = max(pid for pid, _ in resolved)
    save_despiked(km, device, new_despiked)
    if spike_ids:
        log.info(f"dev {device}: despike flagged {len(spike_ids)} spikes "
                 f"{dict(res.reject_counts())}, cleared {len(clean_ids)}")
    return len(clean_ids), len(spike_ids)


# ── per-device tick ────────────────────────────────────────────────────────────

def process_device(km, device, now_ts):
    """Seed-or-resume fetch, upsert, despike, notify. Returns inserted count."""
    now_aware = datetime.now(timezone.utc)
    st = load_state(km, device)
    history_from = None
    if st is None or st["last_fixtime"] is None:
        frm = now_aware - timedelta(days=SEED_DAYS)
        history_from = _to_naive(frm)
        log.info(f"dev {device}: seeding last {SEED_DAYS:.0f}d")
    else:
        # resume from the live edge; overlap is harmless (DO NOTHING). The
        # stored cursor is naive UTC → tag it UTC for the REST query.
        frm = st["last_fixtime"].replace(tzinfo=timezone.utc)

    inserted, max_id, max_fix = upsert_positions(km, device, frm, now_aware)
    if max_id is not None:
        save_edge(km, device, max_id, max_fix, history_from)
    elif history_from is not None:
        # seeded a device with no positions in the window — record history_from
        # so we do not re-seed every tick.
        save_edge(km, device, 0, history_from, history_from)

    cleared, _spikes = despike_device(km, device, now_ts)
    if max_id is not None:
        notify_available(km, device, max_id)
    return inserted


def run_tick(km, now_ts, job_id=None):
    total = 0
    for device in traccar_devices():
        if _stop or (job_id is not None and job_cancelled(km, job_id)):
            break
        total += process_device(km, device, now_ts)
    return total


def retention(km):
    """Drop km_positions rows older than the rolling buffer. OFF by default
    (loader.retention_enabled) per contract open point 3 — retention only runs
    once the full-history / re-enable flows are stable and the buffer is proven
    to cover the slowest consumer."""
    cutoff = _to_naive(datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS))
    with km.cursor() as cur:
        cur.execute("DELETE FROM km_positions WHERE fixtime < %s", (cutoff,))
        n = cur.rowcount
    km.commit()
    if n:
        log.info(f"retention: dropped {n} rows older than {RETENTION_DAYS:.0f}d")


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


def run_fetch(km, job_id, params, now_ts):
    """loader.fetch {device_ids?, from?, to?, full_history?}: page the range in,
    despike it, notify. The done IS the consumer's 'go ahead' signal."""
    devices = params.get("device_ids") or traccar_devices()
    to_aware = (_parse_fixtime(params["to"]).astimezone(timezone.utc)
                if params.get("to") else datetime.now(timezone.utc))
    if params.get("from"):
        frm_aware = _parse_fixtime(params["from"]).astimezone(timezone.utc)
    elif params.get("full_history"):
        frm_aware = datetime(2000, 1, 1, tzinfo=timezone.utc)
    else:
        frm_aware = to_aware - timedelta(days=SEED_DAYS)

    total = 0
    for device in devices:
        if _stop or job_cancelled(km, job_id):
            return "cancelled", {"inserted": total}
        inserted, max_id, max_fix = upsert_positions(km, device, frm_aware, to_aware)
        if max_id is not None:
            save_edge(km, device, max_id, max_fix, _to_naive(frm_aware))
            despike_device(km, device, now_ts)
            notify_available(km, device, max_id)
            total += inserted
    return "done", {"inserted": total, "devices": len(devices)}


# ── main loop (mirrors pruner.py) ──────────────────────────────────────────────

def main():
    log.info(f"Loader starting | traccar={TRACCAR_API} "
             f"token={'set' if TRACCAR_TOKEN else 'MISSING'}")
    km = connect()
    bootstrap(km)

    while not _stop:
        try:
            now_ts = time.time()
            settings = snapshot_settings(km)

            job = claim_job(km)
            current_job = job[0] if job else None
            heartbeat(km, {"tick_s": settings["tick_s"], "enabled": settings["enabled"],
                           "token": bool(TRACCAR_TOKEN), "current_job": current_job})

            if job:
                job_id, _kind, params = job
                log.info(f"Claimed job #{job_id} loader.fetch {params}")
                try:
                    status, result = run_fetch(km, job_id, params, now_ts)
                    finish_job(km, job_id, status, result)
                    log.info(f"Job #{job_id} {status}: {result}")
                except Exception as e:  # noqa: BLE001 — a bad job must not kill the worker
                    km.rollback()
                    finish_job(km, job_id, "failed", {"error": repr(e)})
                    log.error(f"Job #{job_id} failed: {e!r}")
                continue

            if not settings["enabled"] or not TRACCAR_TOKEN:
                time.sleep(settings["tick_s"])
                continue

            t0 = time.perf_counter()
            inserted = run_tick(km, now_ts)
            if settings["retention_enabled"]:
                retention(km)
            log.info(f"tick: +{inserted} positions in {(time.perf_counter()-t0)*1000:.0f}ms")
            time.sleep(settings["tick_s"])

        except psycopg2.Error as e:
            log.error(f"DB error: {e!r} — recovering")
            try:
                km.rollback()
            except Exception:
                pass
            if km.closed:
                km = connect()
            time.sleep(DEFAULT_TICK_S)
        except requests.RequestException as e:
            log.error(f"Traccar API error: {e!r} — backing off")
            time.sleep(DEFAULT_TICK_S)

    log.info("Stopped cleanly")
    km.close()


if __name__ == "__main__":
    main()
