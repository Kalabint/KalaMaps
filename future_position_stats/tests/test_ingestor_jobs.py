"""Unit tests for the fuposta.rebuild job machinery in ingestor.py.

The rebuild exists because the device-blind agg tables cannot subtract a
device's contribution (tdigests don't subtract) — any exit from the desired
h3 set requires a full wipe + re-ingest. These tests pin:

  - reconcile_dropped hands a drop to km_h3_drop (its cells queued, its cursor taken;
    heavy also deletes the pair's fine head): no rebuild
  - enqueue_rebuild is deduplicated (no second row while queued/running)
  - run_rebuild wipes the derived tables AND the cursors in ONE transaction
    (never one without the other: cursor reset with aggregates kept would
    double-count, truncate with cursors kept would under-count), and only
    then marks the job done
  - claim_rebuild_job returns None when the queue is empty

DB access is faked: FakeConn records every execute and COMMIT marker so the
transaction boundaries themselves are assertable.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import time  # noqa: E402
from datetime import datetime, timedelta  # noqa: E402

import ingestor  # noqa: E402


class FakeCursor:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.conn.events.append((" ".join(sql.split()), params))

    def fetchone(self):
        if self.conn.fetch_results:
            return self.conn.fetch_results.pop(0)
        return None

    def fetchall(self):
        return self.conn.fetch_results.pop(0) if self.conn.fetch_results else []


class FakeConn:
    """Records executes and COMMIT markers in one ordered event list; scripted
    fetchone results are consumed FIFO."""

    def __init__(self, fetch_results=None):
        self.events = []
        self.fetch_results = list(fetch_results or [])

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.events.append(("COMMIT", None))

    def sqls(self):
        return [e[0] for e in self.events]


def test_enqueue_rebuild_inserts_deduped_and_returns_id():
    conn = FakeConn(fetch_results=[(42,)])
    job_id = ingestor.enqueue_rebuild(conn, "test drop")
    assert job_id == 42
    insert = conn.events[0]
    assert "INSERT INTO km_jobs" in insert[0]
    # dedup guard: no second row while one is queued/running
    assert "NOT EXISTS" in insert[0] and "'queued', 'running'" in insert[0]
    assert insert[1] == (ingestor.REBUILD_JOB_KIND, ingestor.REBUILD_JOB_KIND)
    assert conn.sqls()[-1] == "COMMIT"


def test_enqueue_rebuild_dedup_returns_none():
    conn = FakeConn(fetch_results=[None])
    assert ingestor.enqueue_rebuild(conn, "second drop") is None
    # still exactly one INSERT attempt + commit, no retry
    assert sum("INSERT INTO km_jobs" in s for s in conn.sqls()) == 1


def test_reconcile_dropped_light_queues_its_cells_no_rebuild():
    conn = FakeConn(fetch_results=[(7,)])  # km_h3_drop: cells queued
    cursors = {("traccar", 52): 12345}
    stale = ingestor.reconcile_dropped(conn, cursors, desired=set(), mode="light")
    assert stale == {("traccar", 52)}
    drop = next(e for e in conn.events if "km_h3_drop" in e[0])
    assert drop[1] == ("traccar", 52)
    sqls = conn.sqls()
    # light: the drop only — NO fine-head delete (km_h3_stats is empty in light)
    assert not any("DELETE FROM km_h3_stats" in s for s in sqls)
    assert not any("INSERT INTO km_jobs" in s for s in sqls)
    assert sqls[-1] == "COMMIT"


def test_reconcile_dropped_heavy_also_deletes_fine_head():
    conn = FakeConn(fetch_results=[(8,)])
    cursors = {("traccar", 52): 12345}
    ingestor.reconcile_dropped(conn, cursors, desired=set(), mode="heavy")
    sqls = conn.sqls()
    assert any("DELETE FROM km_h3_stats" in s for s in sqls)
    assert any("km_h3_drop" in s for s in sqls)
    assert not any("INSERT INTO km_jobs" in s for s in sqls)


def test_reconcile_dropped_no_stale_no_enqueue():
    conn = FakeConn()
    cursors = {("traccar", 1): 100}
    stale = ingestor.reconcile_dropped(conn, cursors, desired={("traccar", 1)}, mode="light")
    assert stale == set()
    assert conn.events == []  # nothing executed at all


def test_run_rebuild_wipes_tables_and_cursors_in_one_tx_then_finishes():
    conn = FakeConn()
    ingestor.run_rebuild(conn, job_id=42)
    sqls = conn.sqls()

    truncate_i = next(i for i, s in enumerate(sqls) if s.startswith("TRUNCATE"))
    cursor_del_i = next(i for i, s in enumerate(sqls) if "DELETE FROM system_cursors" in s)
    first_commit_i = sqls.index("COMMIT")
    finish_i = next(i for i, s in enumerate(sqls) if "UPDATE km_jobs" in s)

    # every derived table in the single TRUNCATE
    for table in (
        "km_h3_stats",
        "km_h3_agg",
        "km_h3_agg_all",
        "km_h3_agg_by_dir",
        "km_h3_agg_by_hour",
        "km_h3_todo",
    ):
        assert table in sqls[truncate_i]
    # atomicity: truncate AND cursor delete BOTH before the first COMMIT
    assert truncate_i < first_commit_i and cursor_del_i < first_commit_i
    # job finished only after the wipe committed
    assert finish_i > first_commit_i
    finish_params = conn.events[finish_i][1]
    assert finish_params[0] == "succeeded" and finish_params[2] == 42


def test_claim_rebuild_job_empty_queue_returns_none():
    conn = FakeConn(fetch_results=[None])
    assert ingestor.claim_rebuild_job(conn) is None
    claim = conn.events[0]
    assert "FOR UPDATE SKIP LOCKED" in claim[0]
    assert "status='queued'" in claim[0]


def test_claim_rebuild_job_returns_id():
    conn = FakeConn(fetch_results=[(9,)])
    assert ingestor.claim_rebuild_job(conn) == 9


def test_run_rebuild_also_wipes_the_hour_rows_and_records_the_rules():
    conn = FakeConn()
    ingestor.run_rebuild(conn, job_id=43)
    sqls = conn.sqls()
    truncate = next(s for s in sqls if s.startswith("TRUNCATE"))
    # the hour rows share the cursor: kept with the cursors reset they would count twice
    assert "km_device_hour_cells" in truncate
    comment_i = next(i for i, s in enumerate(sqls) if s.startswith("COMMENT ON TABLE km_h3_agg"))
    assert f"'rules {ingestor.RULES_VERSION}'" in sqls[comment_i]
    assert comment_i < sqls.index("COMMIT")


def test_rules_state_reads_the_table_comment():
    assert ingestor.rules_state(FakeConn(fetch_results=[("rules 7",)])) == ("7", "done")
    assert ingestor.rules_state(FakeConn(fetch_results=[("rules 7 rolling",)])) == ("7", "rolling")
    assert ingestor.rules_state(FakeConn(fetch_results=[("rules 7 preparing",)])) == (
        "7",
        "preparing",
    )
    assert ingestor.rules_state(FakeConn(fetch_results=[(None,)])) == (None, "done")
    assert ingestor.rules_state(FakeConn(fetch_results=[("something else",)])) == (None, "done")


def test_change_check_full_first_then_recent_then_full_again():
    check = ingestor.ChangeCheck()
    key = ("traccar", 1)
    assert check.due(key, 1000.0) == "all"
    check.checked_all[key] = check.checked_recent[key] = 1000.0
    assert check.due(key, 1000.0 + ingestor.CHECK_RECENT_S - 1) is None
    assert check.due(key, 1000.0 + ingestor.CHECK_RECENT_S) == "recent"
    assert check.due(key, 1000.0 + ingestor.CHECK_ALL_S) == "all"


def test_check_changes_queues_in_batches_by_hour_of_day(monkeypatch):
    hours = [datetime(2026, 1, 1) + timedelta(hours=i) for i in range(30)]
    calls = []
    monkeypatch.setattr(
        ingestor, "changed_hours", lambda c, s, d, since: hours if since is None else []
    )
    monkeypatch.setattr(
        ingestor,
        "_chunk_call",
        lambda c, sql, params, s, d, what: calls.append((params[2], params[3])) or (7,),
    )
    check = ingestor.ChangeCheck()
    deadline = time.monotonic() + 60
    done = ingestor.check_changes(FakeConn(), check, [("traccar", 1)], deadline)
    assert done == 30
    assert [len(b) for b, _ in calls] == [
        ingestor.QUEUE_HOURS_PER_CALL,
        30 - ingestor.QUEUE_HOURS_PER_CALL,
    ]
    assert not any(q for _, q in calls)  # few: per hour of the day, not for every hour
    first = [h.hour for h in calls[0][0]]
    assert first == sorted(first)  # one hour of the day after the other
    assert check.pending == {}


def test_check_changes_many_go_to_the_cell_queue(monkeypatch):
    many = [datetime(2026, 1, 1) + timedelta(hours=i) for i in range(ingestor.CHANGED_QUEUE + 1)]
    monkeypatch.setattr(ingestor, "changed_hours", lambda c, s, d, since: many)
    queued = []
    monkeypatch.setattr(
        ingestor,
        "_chunk_call",
        lambda c, sql, params, s, d, what: queued.append(params[3]) or (0,),
    )
    conn = FakeConn()
    deadline = time.monotonic() + 60
    done = ingestor.check_changes(conn, ingestor.ChangeCheck(), [("traccar", 1)], deadline)
    assert done == len(many)
    assert queued and all(queued)  # many: queued for every hour, each cell once
    assert not any("INSERT INTO km_jobs" in s for s in conn.sqls())  # no rebuild


def test_start_rolling_resumes_where_it_stopped():
    # a set-up cut short: the start step and device 1 are done -> only device 2 runs,
    # the start step (moving the cursors) is not run again
    conn = FakeConn(fetch_results=[[("", -1), ("traccar", 1)], (5,)])
    ingestor.start_rolling(conn, [("traccar", 1), ("traccar", 2)], resume=True)
    sqls = conn.sqls()
    assert not any("km_h3_rolling_start" in s for s in sqls)
    devices = [e[1] for e in conn.events if "km_h3_rolling_device" in e[0]]
    assert devices == [("traccar", 2)]
    marks = [e[1] for e in conn.events if "INSERT INTO km_h3_prep" in e[0]]
    assert marks == [("traccar", 2)]
    assert any("DELETE FROM km_h3_prep" in s for s in sqls)  # cleared once rolling


def test_start_rolling_fresh_runs_the_start_step_and_marks_it():
    conn = FakeConn(fetch_results=[(100,), (5,)])
    ingestor.start_rolling(conn, [("traccar", 1)], resume=False)
    sqls = conn.sqls()
    start_i = next(i for i, s in enumerate(sqls) if "km_h3_rolling_start" in s)
    mark_i = next(i for i, s in enumerate(sqls) if "INSERT INTO km_h3_prep" in s)
    # the start step and its mark commit together
    assert start_i < mark_i < sqls.index("COMMIT", start_i)
