#!/usr/bin/env python3
"""
kalamaps_pruner — continuous pruner service.

Blueprint: future_position_stats/ingestor.py (cursor resume, chunked, sleep-on-
empty, SIGTERM-graceful, DB-error recovery). Algorithm: pruner_core (the
robust two-state machine + nested LOD dither chain).

Reads raw positions from a SOURCE table (tc_positions today; km_positions once
the loader lands — env-swappable) and writes the pruned visual archive km_pruned
(d_level / t_level) into kalamaps_db. Resumable per device via km_pruner_state.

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
    KM_DB                  output db (default kalamaps_db)
    KM_PRUNER_SOURCE_DB    source db (default traccar_db)
    KM_PRUNER_SOURCE_TABLE source table (default public.tc_positions)
    KM_PRUNER_SOURCE_KNOTS '1' = source speed is knots, convert ×1.852 (default 1)
    KM_PRUNER_LOOKBACK_S   backward context window (default 21600 = 6 h)
    KM_PRUNER_INITIAL_S    first-touch incremental window (default 86400 = 1 d)
    KM_PRUNER_BACKFILL_DAYS backfill chunk size in days (default 14)
    PRUNER_TICK_S          fallback loop tick when km_settings absent (default 60)
"""
import json
import os
import signal
import time
import logging
import multiprocessing as mp

import psycopg2
import psycopg2.extras

from despike import despike
from pruner_core import Point, RobustConfig, prune, assign_levels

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
SRC_DB = os.environ.get("KM_PRUNER_SOURCE_DB", "traccar_db")
SRC_TABLE = os.environ.get("KM_PRUNER_SOURCE_TABLE", "public.tc_positions")
SRC_KNOTS = os.environ.get("KM_PRUNER_SOURCE_KNOTS", "1") == "1"
# Reading the loader's km_positions (vs raw tc_positions): take only the clean
# rows (despike already ran upstream — is_spike=false). Off = no such column.
SRC_CLEAN = os.environ.get("KM_PRUNER_SOURCE_CLEAN", "0") == "1"

HORIZON_S = 300.0
DEFER_MAX_S = 86400.0  # cap on the open-excursion commit deferral: past this the
                       # tail commits conservatively (dead device / week-long gap
                       # must not stall the cursor or busy-loop the tick)
LOOKBACK_S = float(os.environ.get("KM_PRUNER_LOOKBACK_S", 21600))
INITIAL_S = float(os.environ.get("KM_PRUNER_INITIAL_S", 86400))
BACKFILL_DAYS = float(os.environ.get("KM_PRUNER_BACKFILL_DAYS", 14))
DEFAULT_TICK_S = float(os.environ.get("PRUNER_TICK_S", 60))
# devices are independent → backfill/rebuild fan out one process per device.
# Default leaves 2 cores for Postgres + the rest of the stack.
PARALLELISM = int(os.environ.get("KM_PRUNER_WORKERS", "0")) or max(1, (os.cpu_count() or 2) - 2)

SCHEMA_FILE = os.path.join(os.path.dirname(__file__), "schema.sql")
SPEED_FACTOR = 1.852 if SRC_KNOTS else 1.0

TIER_SEED = [
    (0, 8192, 2048, 0), (1, 1024, 512, 5), (2, 512, 256, 9), (3, 256, 128, 10),
    (4, 128, 64, 11), (5, 64, 64, 12), (6, 32, 64, 14), (7, 16, 64, 18), (8, 8, 64, 19),
]

_stop = False


def _handle_signal(sig, _frame):
    global _stop
    log.info(f"Signal {sig} received — stopping after current unit of work")
    _stop = True


signal.signal(signal.SIGINT, _handle_signal)
signal.signal(signal.SIGTERM, _handle_signal)


def connect(dbname):
    return psycopg2.connect(host=PGHOST, port=PGPORT, user=PGUSER, password=PGPASS, dbname=dbname)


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
                "INSERT INTO km_tiers (lod_level, distance_m, time_min, min_zoom) VALUES %s",
                TIER_SEED,
            )
            log.info("Seeded km_tiers (9-tier pyramid)")
    km.commit()
    log.info("Bootstrap complete")


def load_tiers(km):
    with km.cursor() as cur:
        cur.execute("SELECT lod_level, distance_m, time_min FROM km_tiers ORDER BY lod_level")
        return [
            {"lod_level": r[0], "distance_m": float(r[1]), "time_min": float(r[2])}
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


# ── device processing ────────────────────────────────────────────────────────

def device_ids(src):
    # Distinct device ids present in the source — works for both tc_positions
    # and km_positions (no dependency on a tc_devices table in the source DB).
    with src.cursor() as cur:
        cur.execute(f"SELECT DISTINCT deviceid FROM {SRC_TABLE} ORDER BY deviceid")
        return [r[0] for r in cur.fetchall()]


def load_state(km, device):
    with km.cursor() as cur:
        cur.execute(
            "SELECT last_processed_id, state FROM km_pruner_state WHERE deviceid = %s", (device,)
        )
        row = cur.fetchone()
    km.commit()
    if not row:
        return 0, {}
    return row[0], (row[1] or {})


# Verbatim source columns we copy 1:1 into km_pruned (geom as hex EWKB so the
# geometry round-trips byte-exact across the DB boundary). longitude/latitude/
# speed feed the algorithm only; they are not stored separately.
_FETCH_COLS = (
    "id, EXTRACT(EPOCH FROM fixtime) AS epoch, ST_X(geom) AS longitude, ST_Y(geom) AS latitude, "
    "fixtime, speed, course, altitude, accuracy, attributes, "
    "encode(ST_AsEWKB(geom), 'hex') AS geom_hex"
)


def _fetch_rows(src, device, start_epoch, end_epoch):
    """Full source rows (verbatim) for the window, ordered for the machine."""
    where = ["deviceid = %s", "fixtime < to_timestamp(%s)"]
    params = [device, end_epoch]
    if start_epoch is not None:
        where.append("fixtime >= to_timestamp(%s)")
        params.append(start_epoch)
    if SRC_CLEAN:
        where.append("is_spike = false")  # km_positions: skip spikes + pending
    sql = f"SELECT {_FETCH_COLS} FROM {SRC_TABLE} WHERE " + " AND ".join(where) + " ORDER BY fixtime, id"
    with src.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def _point(r):
    # algorithm needs km/h; speed is the only converted value, and only here
    return Point(r[0], float(r[1]), float(r[2]), float(r[3]),
                 (r[5] or 0.0) * SPEED_FACTOR, float(r[8] or 0.0))


def prune_band(src, km, device, commit_start, commit_end, tiers, defer=True):
    """Reprocess [commit_start-LOOKBACK, commit_end+HORIZON) for context, commit
    only kept points in [commit_start, effective_end) (delete-and-replace the
    band). commit_start may be None (from the beginning).

    Returns (kept_committed, max_id, effective_end). With defer=True, effective_end
    < commit_end when the despike left an excursion OPEN at the end of the fetched
    data: its verdict needs the next fix (event-driven look-ahead), so the tail
    defers to the next run rather than committing a maybe-spike. That deferral is
    for the INCREMENTAL live edge (resume-forward). Historical backfill chunks pass
    defer=False — they have full forward context (data continues past commit_end,
    fetched to +HORIZON) and may be processed newest-first, where there is no
    forward chunk to resume into; they commit the whole [commit_start, commit_end)."""
    fetch_start = None if commit_start is None else commit_start - LOOKBACK_S
    src_rows = _fetch_rows(src, device, fetch_start, commit_end + HORIZON_S)
    if len(src_rows) < 2:
        return 0, None, commit_end

    pts = [_point(r) for r in src_rows]
    raw = {r[0]: r for r in src_rows}  # id -> verbatim source row
    dres = despike(pts)
    if dres.rejects:
        log.info(f"dev {device}: despike dropped {len(dres.rejects)} "
                 f"{dict(dres.reject_counts())}")

    eff_end = commit_end
    t0_open = dres.unresolved_t0
    if defer and t0_open is not None and t0_open < commit_end:
        lo_bound = commit_start if commit_start is not None else float("-inf")
        if commit_end - t0_open <= DEFER_MAX_S and t0_open > lo_bound:
            eff_end = t0_open

    kept = prune(dres.kept, RobustConfig())
    levels = assign_levels(kept, tiers)

    lo = commit_start if commit_start is not None else float("-inf")
    commit = [k for k in kept if lo <= k.p.t < eff_end]

    # 1:1 copy: every value comes straight from the source row; the pruner only
    # appends the two LOD tags. r = (id, epoch, lon, lat, fixtime, speed,
    # course, altitude, accuracy, attributes, geom_hex).
    rows = []
    for k in commit:
        r = raw[k.p.id]
        d, t = levels[k.p.id]
        rows.append((r[0], device, r[4], r[10], r[5], r[6], r[7], r[8], r[9], d, t))

    with km.cursor() as cur:
        if commit_start is None:
            cur.execute(
                "DELETE FROM km_pruned WHERE deviceid = %s AND fixtime < to_timestamp(%s)",
                (device, eff_end),
            )
        else:
            cur.execute(
                "DELETE FROM km_pruned WHERE deviceid = %s "
                "AND fixtime >= to_timestamp(%s) AND fixtime < to_timestamp(%s)",
                (device, commit_start, eff_end),
            )
        if rows:
            psycopg2.extras.execute_values(
                cur,
                "INSERT INTO km_pruned (id, deviceid, fixtime, geom, speed, course, "
                "altitude, accuracy, attributes, d_level, t_level) VALUES %s",
                rows,
                template="(%s, %s, %s, %s::geometry, %s, %s, %s, %s, %s, %s, %s)",
                page_size=1000,
            )
    max_id = max((k.p.id for k in commit), default=None)
    return len(commit), max_id, eff_end


def save_state(km, device, max_id, last_fixtime, extra):
    # last_fixtime is GREATEST-merged so out-of-order chunk commits (newest-first
    # backfill, parallel devices) never regress the incremental resume cursor —
    # it always ends at the newest fix processed. Other state fields take the
    # latest write. GREATEST ignores NULLs, so a first-ever insert is fine.
    state = {"last_fixtime": last_fixtime, **extra}
    with km.cursor() as cur:
        cur.execute(
            """INSERT INTO km_pruner_state (deviceid, last_processed_id, state, updated_at)
               VALUES (%s, %s, %s, now())
               ON CONFLICT (deviceid) DO UPDATE
               SET last_processed_id = GREATEST(km_pruner_state.last_processed_id, EXCLUDED.last_processed_id),
                   state = jsonb_set(
                       EXCLUDED.state, '{last_fixtime}',
                       to_jsonb(GREATEST(
                           (km_pruner_state.state->>'last_fixtime')::float,
                           (EXCLUDED.state->>'last_fixtime')::float)),
                       true),
                   updated_at = now()""",
            (device, max_id or 0, json.dumps(state)),
        )
    km.commit()


def process_device_incremental(src, km, device, tiers, now_ts):
    horizon = now_ts - HORIZON_S
    _, state = load_state(km, device)
    last_fixtime = state.get("last_fixtime")
    commit_start = last_fixtime if last_fixtime is not None else (horizon - INITIAL_S)
    if commit_start >= horizon:
        return 0
    n, max_id, eff_end = prune_band(src, km, device, commit_start, horizon, tiers)
    km.commit()
    save_state(km, device, max_id, eff_end, {"last_run": now_ts, "last_kept": n})
    return n


# ── jobs ─────────────────────────────────────────────────────────────────────

def claim_job(km):
    with km.cursor() as cur:
        cur.execute(
            """UPDATE km_jobs SET status='running', worker=%s, started_at=now()
               WHERE id = (SELECT id FROM km_jobs
                           WHERE kind = ANY(%s) AND status='queued'
                           ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id, kind, params""",
            (f"{WORKER_NAME}@{os.uname().nodename}",
             ["pruner.run", "pruner.backfill", "pruner.rebuild"]),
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


def earliest_fixtime(src, devices):
    with src.cursor() as cur:
        cur.execute(
            f"SELECT EXTRACT(EPOCH FROM min(fixtime)) FROM {SRC_TABLE} WHERE deviceid = ANY(%s)",
            (list(devices),),
        )
        row = cur.fetchone()
    return float(row[0]) if row and row[0] is not None else None


def _device_backfill(args):
    """Pool worker: one device, NEWEST-first chunks, own DB connections (never
    share the parent's across a fork). Newest-first so the recent data a user
    watches fills first; each chunk commits in full (defer=False) since there is
    no forward chunk to resume a deferral into when walking backward. Refreshes
    the shared worker heartbeat + checks cancel every chunk."""
    device, from_ts, horizon, chunk, tiers, job_id, now_ts = args
    km = connect(KM_DB)
    src = connect(SRC_DB)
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
            n, max_id, _eff = prune_band(src, km, device, lo, hi, tiers, defer=False)
            km.commit()
            # GREATEST-merged cursor → the newest chunk (first) sets resume=horizon
            save_state(km, device, max_id, hi, {"last_run": now_ts, "backfill": True})
            with km.cursor() as cur:
                cur.execute("UPDATE km_workers SET last_seen = now() WHERE name = %s", (WORKER_NAME,))
            km.commit()
            kept += n
            hi = lo
    finally:
        km.close()
        src.close()
    return device, kept


def run_backfill(src, km, job_id, params, tiers, now_ts):
    """Parallel by device (devices are independent): a pool of PARALLELISM
    processes, each owning one device end-to-end, newest-first. All cores fill
    different devices' recent data at once instead of one device at a time on one
    core. Each worker self-checks cancel + refreshes the heartbeat per chunk;
    the parent aggregates as devices complete and terminates the pool on cancel."""
    horizon = now_ts - HORIZON_S
    devices = params.get("device_ids") or device_ids(src)
    from_ts = params.get("from_fixtime")
    if from_ts is None:
        from_ts = earliest_fixtime(src, devices)  # concrete start so we can window
    if from_ts is None or not devices:
        return "done", {"kept": 0, "devices": 0}
    chunk = BACKFILL_DAYS * 86400
    n_proc = max(1, min(PARALLELISM, len(devices)))
    tasks = [(d, from_ts, horizon, chunk, tiers, job_id, now_ts) for d in devices]
    log.info(f"backfill: {len(devices)} devices over {n_proc} procs, "
             f"newest-first from {from_ts:.0f}")

    total_kept = 0
    done = 0
    # spawn (not fork): a fresh interpreter per worker, so no inherited libpq
    # connections to corrupt — each worker opens its own in _device_backfill.
    with mp.get_context("spawn").Pool(n_proc) as pool:
        for device, kept in pool.imap_unordered(_device_backfill, tasks):
            total_kept += kept
            done += 1
            job_progress(km, job_id, {"devices_done": done, "of": len(devices),
                                      "kept": total_kept, "last_device": device})
            if _stop or job_cancelled(km, job_id):
                pool.terminate()
                return "cancelled", {"kept": total_kept, "devices_done": done}
    return "done", {"kept": total_kept, "devices": len(devices)}


def run_rebuild(src, km, job_id, params, tiers, now_ts):
    """Wipe + re-backfill. from_fixtime in params bounds the rebuild window
    (e.g. last 2 years); absent = full history. The wipe is always total, so
    the result contains exactly the rebuilt window."""
    devices = params.get("device_ids") or device_ids(src)
    for device in devices:
        with km.cursor() as cur:
            cur.execute("DELETE FROM km_pruned WHERE deviceid = %s", (device,))
            cur.execute("DELETE FROM km_pruner_state WHERE deviceid = %s", (device,))
        km.commit()
    return run_backfill(src, km, job_id, params, tiers, now_ts)


def run_incremental_slice(src, km, tiers, now_ts, job_id=None):
    total = 0
    for device in device_ids(src):
        if _stop or (job_id is not None and job_cancelled(km, job_id)):
            break
        try:
            total += process_device_incremental(src, km, device, tiers, now_ts)
        except psycopg2.Error:
            km.rollback()
            raise
    return total


# ── main loop ────────────────────────────────────────────────────────────────

def main():
    log.info(f"Pruner starting | source={SRC_DB}.{SRC_TABLE} knots={SRC_KNOTS} "
             f"lookback={LOOKBACK_S:.0f}s")
    km = connect(KM_DB)
    src = connect(SRC_DB)
    bootstrap(km)

    while not _stop:
        try:
            now_ts = time.time()
            settings = snapshot_settings(km)
            tiers = load_tiers(km)

            job = claim_job(km)
            current_job = job[0] if job else None
            heartbeat(km, {"tick_s": settings["tick_s"], "enabled": settings["enabled"],
                           "current_job": current_job})

            if job:
                job_id, kind, params = job
                log.info(f"Claimed job #{job_id} {kind} {params}")
                try:
                    if kind == "pruner.backfill":
                        status, result = run_backfill(src, km, job_id, params, tiers, now_ts)
                    elif kind == "pruner.rebuild":
                        status, result = run_rebuild(src, km, job_id, params, tiers, now_ts)
                    else:  # pruner.run
                        kept = run_incremental_slice(src, km, tiers, now_ts, job_id)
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
            kept = run_incremental_slice(src, km, tiers, now_ts)
            log.info(f"tick: kept {kept} pts in {(time.perf_counter()-t0)*1000:.0f}ms")
            time.sleep(settings["tick_s"])

        except psycopg2.Error as e:
            log.error(f"DB error: {e!r} — recovering")
            for c, name in ((km, KM_DB), (src, SRC_DB)):
                try:
                    c.rollback()
                except Exception:
                    pass
            if km.closed:
                km = connect(KM_DB)
            if src.closed:
                src = connect(SRC_DB)
            time.sleep(DEFAULT_TICK_S)

    log.info("Stopped cleanly")
    km.close()
    src.close()


if __name__ == "__main__":
    main()
