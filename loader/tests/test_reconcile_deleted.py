"""Unit tests for loader.reconcile_deleted — the deleted-device purge.

deleteDevice (webservice) writes a km_deleted_devices marker with purged_at NULL in
one short request; the loader spreads the device's km_positions / km_pruned purge
over ticks instead. These tests pin:

  - the purge is the reconcile_disabled shape: capped ctid batches per device,
    keyed on (server_id, deviceid), one commit per tick, the cap shared across
    markers and both tables
  - the km_loader_state / km_pruner_state rows go and purged_at is stamped ONLY
    once both big tables are empty (the emptiness predicate guards them)
  - a marker whose purge finished (purged_at set) is never picked up again: the
    marker SELECT filters on purged_at IS NULL
  - busy: True while a marker is unfinished (cap reached mid-purge), False when
    every marker finished
  - logging: once per device when its purge starts and when it ends, not per tick

DB access is faked (the loader-tests pattern): the fake records every statement and
answers DML from a scripted rowcount queue, one entry per DELETE/UPDATE in order,
so each tick scripts exactly the five statements one marker runs.
"""

import logging
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402


class FakeCursor:
    def __init__(self, fake):
        self.fake = fake
        self.rowcount = 0
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        # psycopg2 raises when the placeholders and the parameters disagree; so does the fake.
        assert sql.count("%s") == len(params or ()), (sql, params)
        sql = " ".join(sql.split())
        self.fake.executed.append((sql, params))
        self.rowcount = 0
        if sql.startswith("SELECT to_regclass"):
            self._rows = [(self.fake.table_exists,)]
        elif sql.startswith("SELECT"):
            self._rows = self.fake.markers
        else:  # DELETE / UPDATE: answered from the scripted rowcount queue
            self.rowcount = self.fake.rowcounts.pop(0) if self.fake.rowcounts else 0
            self._rows = []

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._rows[0] if self._rows else None


class FakeKm:
    def __init__(self, markers=(), rowcounts=(), table_exists=True):
        self.table_exists = table_exists  # whether the webservice created km_deleted_devices
        self.markers = list(markers)  # rows of the marker SELECT
        self.rowcounts = list(rowcounts)  # one entry per DELETE/UPDATE, in order
        self.executed = []
        self.commits = 0

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.commits += 1

    def sqls(self):
        return [s for s, _ in self.executed]


def test_purge_spans_ticks_within_the_cap():
    loader._deleted_purge_started.clear()
    cap = 500000
    # tick 1: km_positions eats the whole cap (500k), km_pruned gets the rest (0);
    # rows remain, so the guarded stamp does not fire -> busy
    km = FakeKm(markers=[("srv", 7)], rowcounts=[cap, 0, 0, 0, 0])
    assert loader.reconcile_deleted(km) is True
    pos = next(e for e in km.executed if "DELETE FROM km_positions" in e[0])
    assert pos[0].startswith(
        "DELETE FROM km_positions WHERE ctid IN ( SELECT ctid FROM km_positions"
    )
    assert pos[0].endswith("WHERE server_id = %s AND deviceid = %s LIMIT %s)")
    assert pos[1] == ("srv", 7, cap)
    pruned = next(e for e in km.executed if "DELETE FROM km_pruned" in e[0])
    assert pruned[1] == ("srv", 7, 0)  # the cap is spent: LIMIT 0
    stamp = next(e for e in km.executed if "purged_at = now()" in e[0])
    assert "NOT EXISTS" in stamp[0] and "km_positions" in stamp[0] and "km_pruned" in stamp[0]
    assert km.commits == 1  # one commit for the tick

    # tick 2: the last rows go, both tables are empty -> cursors dropped, stamped, idle
    km = FakeKm(markers=[("srv", 7)], rowcounts=[0, 12, 1, 1, 1])
    assert loader.reconcile_deleted(km) is False
    for table in ("km_loader_state", "km_pruner_state"):
        d = next(e for e in km.executed if f"DELETE FROM {table}" in e[0])
        assert d[1] == ("srv", 7, "srv", 7, "srv", 7)
        # the cursor drop waits for BOTH tables: the same emptiness predicate guards it
        assert d[0].count("NOT EXISTS") == 2
        assert "km_positions" in d[0] and "km_pruned" in d[0]
    assert km.commits == 1


def test_finishes_in_one_tick_when_both_tables_are_already_empty():
    loader._deleted_purge_started.clear()
    km = FakeKm(markers=[("srv", 7)], rowcounts=[0, 0, 1, 1, 1])
    assert loader.reconcile_deleted(km) is False
    assert any("purged_at = now()" in s for s in km.sqls())
    # the h3 tables are the ingestor's, never touched here
    assert not any("km_h3" in s for s in km.sqls())


def test_a_finished_marker_is_picked_up_by_nothing():
    loader._deleted_purge_started.clear()
    km = FakeKm()  # purged_at IS NOT NULL answers no rows
    assert loader.reconcile_deleted(km) is False
    assert km.sqls() == [
        "SELECT to_regclass('km_deleted_devices') IS NOT NULL",
        "SELECT server_id, device_id FROM km_deleted_devices WHERE purged_at IS NULL ORDER BY server_id, device_id",
    ]
    assert not any(s.startswith(("DELETE", "UPDATE")) for s in km.sqls())


def test_markers_share_one_capped_tick_and_busy_reports_the_rest():
    loader._deleted_purge_started.clear()
    # marker 1 eats the cap; marker 2 is left for a later tick -> busy, nothing run for it
    km = FakeKm(markers=[("srv", 1), ("srv", 2)], rowcounts=[500000, 0, 0, 0, 0])
    assert loader.reconcile_deleted(km) is True
    assert len([s for s in km.sqls() if "DELETE FROM km_positions" in s]) == 1


def test_state_and_stamp_wait_for_both_tables():
    loader._deleted_purge_started.clear()
    # km_positions still has rows (a full batch), km_pruned is drained: the stamp must
    # not fire even though one table is empty
    km = FakeKm(markers=[("srv", 7)], rowcounts=[500000, 0, 0, 0, 0])
    loader.reconcile_deleted(km)
    stamp = next(e for e in km.executed if "purged_at = now()" in e[0])
    assert stamp[0].count("NOT EXISTS") == 2


def test_logs_start_and_end_once_per_device_not_every_tick(caplog):
    loader._deleted_purge_started.clear()
    caplog.set_level(logging.INFO, logger="loader")
    km = FakeKm(markers=[("srv", 7)], rowcounts=[500000, 0, 0, 0, 0])
    loader.reconcile_deleted(km)
    starts = [r.getMessage() for r in caplog.records if "purge started" in r.getMessage()]
    assert starts == ["reconcile_deleted: server=srv dev=7 purge started"]

    caplog.clear()
    km = FakeKm(markers=[("srv", 7)], rowcounts=[0, 5, 0, 0, 0])  # rows remain
    loader.reconcile_deleted(km)
    msgs = [r.getMessage() for r in caplog.records]
    assert not any("purge started" in m or "purge finished" in m for m in msgs)

    caplog.clear()
    km = FakeKm(markers=[("srv", 7)], rowcounts=[0, 0, 1, 1, 1])  # the last rows go
    loader.reconcile_deleted(km)
    ends = [r.getMessage() for r in caplog.records if "purge finished" in r.getMessage()]
    assert ends == ["reconcile_deleted: server=srv dev=7 purge finished"]
    assert not loader._deleted_purge_started


def test_nothing_to_purge_before_the_webservice_created_the_marker_table():
    km = FakeKm(markers=[("srv", 7)], table_exists=False)
    assert loader.reconcile_deleted(km) is False
    assert not any(s.startswith(("DELETE", "UPDATE")) for s in km.sqls())
