"""A claimed pruner job always ends with a written status, and shows progress while it runs.

The incident: a pruner.backfill of one large device stayed 'running' with progress {} after
the device was fully pruned. The parent's connection sat idle in the transaction
device_units() left open while it waited on the pool; Postgres ended the session after
idle_in_transaction_session_timeout; the first write after the device completed failed,
the handler's rollback raised on the closed connection before finish_job, and the loop
reconnected with nothing remembering the job.

Pinned here: the final status goes through a fresh connection when the run lost its own; a
failed progress write names the device that completed; the reads that ran before the pool
end their transaction; workers merge per-device progress and a top-level pct; jobs left
running are marked failed (never requeued) at startup and between jobs.

DB access is faked; calls are recorded.
"""

import json
import os
import sys

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

NOW = 1_800_000_000.0


class _Conn:
    """Records statements. `dead`: every statement fails the way a session Postgres ended
    fails (OperationalError, then closed=2), and rollback raises like psycopg2 on a closed
    connection. `fetch`: rows answered for a statement containing the key."""

    def __init__(self, dead=False, fetch=None):
        self.dead, self.fetch, self.log, self.closed = dead, fetch or {}, [], 0
        self.commits = 0
        self._last = ""

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        if self.closed:
            raise psycopg2.InterfaceError("connection already closed")
        if self.dead:
            self.closed = 2
            raise psycopg2.OperationalError("terminating connection due to idle-in-transaction")
        self._last = sql
        self.log.append((sql, params))

    def _rows(self):
        return next((v for k, v in self.fetch.items() if k in self._last), [])

    def fetchone(self):
        rows = self._rows()
        return rows[0] if rows else None

    def fetchall(self):
        return self._rows()

    def commit(self):
        if self.closed:
            raise psycopg2.InterfaceError("connection already closed")
        self.commits += 1

    def rollback(self):
        if self.closed:
            raise psycopg2.InterfaceError("connection already closed")

    def close(self):
        self.closed = 1


def _finishes(conn):
    return [p for sql, p in conn.log if sql.startswith("UPDATE km_jobs SET status=%s, finished_at")]


def test_status_is_written_through_a_fresh_connection(monkeypatch):
    dead = _Conn(dead=True)
    fresh = _Conn()
    monkeypatch.setattr(pruner, "_drain_in_flight", lambda km: None)
    monkeypatch.setattr(pruner, "connect", lambda timeout=None: fresh)

    def backfill(km, job_id, params, tiers, now_ts):
        pruner.job_progress(km, job_id, {"devices_done": 1})  # the session is gone
        return "done", {}

    monkeypatch.setattr(pruner, "run_backfill", backfill)
    km = pruner.run_job(dead, (7, "pruner.backfill", {}), [], NOW)
    assert km is fresh
    [(status, result, job_id)] = _finishes(fresh)
    assert (status, job_id) == ("failed", 7)
    assert "OperationalError" in result


def test_a_failed_progress_write_names_the_completed_device(monkeypatch):
    class _Pool:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def imap_unordered(self, fn, tasks):
            return iter([(("srv", 31), 4_810_000, 1.0, 0)])

        def terminate(self):
            pass

    class _Ctx:
        Pool = _Pool

    writes = []

    def progress(km, job_id, top, device=None):
        writes.append((top, device))
        if len(writes) > 1:  # the start of the job went through; the device's end does not
            raise psycopg2.OperationalError("server closed the connection unexpectedly")

    km = _Conn()
    monkeypatch.setattr(pruner, "_drain_in_flight", lambda km: None)
    monkeypatch.setattr(pruner, "device_units", lambda km: [("srv", 31)])
    monkeypatch.setattr(pruner.mp, "get_context", lambda method: _Ctx())
    monkeypatch.setattr(pruner, "job_progress", progress)
    pruner.run_job(km, (8, "pruner.backfill", {"from_fixtime": NOW - 86400}), [], NOW)
    [(status, result, _id)] = _finishes(km)
    assert status == "failed"
    assert "device srv/31 completed (4810000 kept" in result
    assert "only the progress write failed" in result


def test_the_reads_before_the_pool_end_their_transaction():
    for fn, fetch in (
        (pruner.device_units, {"WITH RECURSIVE": [("srv", 31)]}),
        (lambda km: pruner._first_row(km, "srv", 31), {"min(fixtime)": [(1.0,)]}),
        (pruner.load_tiers, {"km_tiers": [(3, 8, 64)]}),
    ):
        km = _Conn(fetch=fetch)
        fn(km)
        assert km.commits == 1, fn.__name__


def test_merge_progress_keeps_every_device_and_the_pct():
    p = pruner.merge_progress({}, {"devices_done": 0, "of": 4, "kept": 0})
    assert p["pct"] == 0
    p = pruner.merge_progress(p, {}, ("srv/1", {"frac": 0.5, "kept": 10}))
    p = pruner.merge_progress(p, {}, ("srv/2", {"frac": 0.25, "kept": 3}))
    p = pruner.merge_progress(p, {}, ("srv/1", {"frac": 1.0, "kept": 20}))
    assert p["devices"] == {"srv/1": {"frac": 1.0, "kept": 20}, "srv/2": {"frac": 0.25, "kept": 3}}
    assert p["pct"] == round(100 * 1.25 / 4, 1)
    assert pruner.merge_progress(p, {"devices_done": 1})["devices"] == p["devices"]


def test_job_progress_merges_into_the_stored_progress():
    stored = {"of": 2, "devices": {"srv/1": {"frac": 1.0, "kept": 5}}, "pct": 50.0}
    km = _Conn(fetch={"FOR UPDATE": [(stored,)]})
    pruner.job_progress(km, 9, {}, device=("srv/2", {"frac": 0.5, "kept": 1}))
    [(_sql, (written, job_id))] = [e for e in km.log if e[0].startswith("UPDATE km_jobs")]
    w = json.loads(written)
    assert job_id == 9 and set(w["devices"]) == {"srv/1", "srv/2"} and w["pct"] == 75.0


def test_a_long_device_reports_progress_per_chunk(monkeypatch):
    chunk = pruner.BACKFILL_DAYS * 86400
    km = _Conn(fetch={"SELECT status FROM km_jobs": [("running",)]})
    writes = []
    monkeypatch.setattr(pruner, "connect", lambda timeout=None: km)
    monkeypatch.setattr(pruner, "_first_row", lambda *a: 0.0)
    monkeypatch.setattr(pruner, "_span_reaped", lambda *a: False)
    monkeypatch.setattr(pruner, "_backfill_reach", lambda *a: (3 * chunk, 1.0))
    monkeypatch.setattr(pruner, "_swap_piece", lambda *a: (5, 1))
    monkeypatch.setattr(pruner, "save_state", lambda *a: None)
    monkeypatch.setattr(
        pruner, "job_progress", lambda km, j, top, device=None: writes.append(device)
    )
    unit, kept, frac, left = pruner._device_backfill(("srv", 31, 0.0, 3 * chunk, chunk, [], 7, NOW))
    assert (unit, kept, frac, left) == (("srv", 31), 15, 1.0, 0)
    assert writes == [
        ("srv/31", {"frac": 0.3333, "kept": 5}),
        ("srv/31", {"frac": 0.6667, "kept": 10}),
        ("srv/31", {"frac": 1.0, "kept": 15}),
    ]


def test_fail_orphans_marks_running_jobs_failed_and_never_requeues():
    km = _Conn(fetch={"RETURNING id": [(3,), (4,)]})
    assert pruner.fail_orphans(km) == [3, 4]
    sql, params = km.log[0]
    assert "status = 'failed'" in sql and "status = 'running'" in sql and "queued" not in sql
    assert json.loads(params[0]) == pruner.ABANDONED
    assert params[1] == pruner.JOB_KINDS and params[2] is None  # startup: any worker
    km = _Conn(fetch={"RETURNING id": []})
    pruner.fail_orphans(km, "pruner@box")
    assert km.log[0][1][2:] == ("pruner@box", "pruner@box")


@pytest.mark.parametrize("claimed", [False, True])
def test_main_sweeps_orphans_at_startup_and_between_jobs(monkeypatch, claimed):
    km = _Conn()
    swept, jobs = [], [(5, "pruner.run", {})] if claimed else []
    monkeypatch.setattr(pruner, "_stop", False)
    monkeypatch.setattr(pruner, "start_health_server", lambda: None)
    monkeypatch.setattr(pruner, "connect_with_retry", lambda: km)
    monkeypatch.setattr(pruner, "bootstrap", lambda km: None)
    monkeypatch.setattr(pruner, "wait_for_source_table", lambda km: True)
    monkeypatch.setattr(pruner, "_shutdown_pool", lambda: None)
    monkeypatch.setattr(pruner.time, "sleep", lambda s: None)
    monkeypatch.setattr(pruner, "fail_orphans", lambda km, worker=None: swept.append(worker))
    monkeypatch.setattr(pruner, "snapshot_settings", lambda km: {"enabled": True, "tick_s": 1})
    monkeypatch.setattr(pruner, "load_tiers", lambda km: [])
    monkeypatch.setattr(pruner, "claim_job", lambda km: jobs.pop() if jobs else None)
    monkeypatch.setattr(pruner, "heartbeat", lambda km, detail: None)
    monkeypatch.setattr(pruner, "run_job", lambda km, job, tiers, now_ts: km)

    def slice_(km, tiers, now_ts, job_id=None):
        pruner._stop = True
        return 0, False

    monkeypatch.setattr(pruner, "run_incremental_slice", slice_)
    pruner.main()
    # startup: any worker's; then once per iteration without a job: this worker's
    assert swept == [None, pruner._worker_tag()]
