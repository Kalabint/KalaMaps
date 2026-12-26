"""The h3_mode the stored statistics were built with survives a restart: only a real switch
empties tables.

The decision is tested without a database. The rest drives main() through its first device
scan on a throwaway database (KM_TEST_THROWAWAY_DB=1), inside one transaction that is rolled
back: the ingestor's commits and rollbacks act on a savepoint.
"""

import os
import sys

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingestor  # noqa: E402
from test_queue_weights_sql import _connect, schema  # noqa: E402, F401


@pytest.mark.parametrize(
    "mark, has_stats, has_agg, setting, expected",
    [
        # a mark is taken as it is, whatever the tables hold
        ("heavy", False, False, "light", "heavy"),
        ("light", False, True, "heavy", "light"),
        ("heavy", True, True, "bogus", "heavy"),
        # no mark: judged by content
        (None, True, True, "light", "heavy"),
        (None, True, False, "light", "heavy"),
        (None, False, True, "heavy", "light"),
        (None, True, True, "bogus", "heavy"),
        (None, False, False, "heavy", "heavy"),
        (None, False, False, "light", "light"),
        (None, False, False, "bogus", "light"),
        # an unknown mark: the setting, so that nothing switches
        ("bogus", True, True, "light", "light"),
        ("bogus", False, True, "heavy", "heavy"),
        ("bogus", True, True, "bogus", "heavy"),
        ("", False, True, "bogus", "light"),
    ],
)
def test_built_mode(mark, has_stats, has_agg, setting, expected):
    assert ingestor.built_mode(mark, has_stats, has_agg, setting) == expected


class OneTransaction:
    """A connection whose commits and rollbacks stay inside one outer transaction."""

    closed = False

    def __init__(self, conn):
        self.conn = conn
        self._run("SAVEPOINT step")

    def _run(self, sql):
        with self.conn.cursor() as cur:
            cur.execute(sql)

    def cursor(self):
        return self.conn.cursor()

    def commit(self):
        self._run("RELEASE SAVEPOINT step; SAVEPOINT step")

    def rollback(self):
        self._run("ROLLBACK TO SAVEPOINT step")

    def close(self):
        pass


@pytest.fixture()
def db(schema):  # noqa: F811
    try:
        conn = _connect()
    except psycopg2.OperationalError as e:
        pytest.skip(f"postgis not reachable: {e}")
    try:
        with conn.cursor() as cur:
            # the webservice's table, absent on a throwaway database
            cur.execute("CREATE TABLE IF NOT EXISTS km_settings (key text PRIMARY KEY, value text)")
            cur.execute(f"TRUNCATE {ingestor.DERIVED_TABLES}")
            cur.execute("DELETE FROM system_cursors")
            cur.execute("COMMENT ON TABLE km_h3_stats IS NULL")
        yield OneTransaction(conn)
    finally:
        conn.rollback()
        conn.close()


CELL = 0x8C70494AB02A9FF


def _seed(db, data, mark=None):
    """Statistics as built in mode `data` (None: nothing built), with a cursor."""
    with db.cursor() as cur:
        if data == "heavy":
            cur.execute(
                "INSERT INTO km_h3_stats (server_id, h3_index, time_bin, direction_bin,"
                " device_id, n, lowest_fixtime, highest_fixtime, highest_pos_id)"
                " VALUES ('__test__', %s, 8, 0, -9004, 1, now(), now(), 1)",
                (CELL,),
            )
        if data:
            cur.execute(
                "INSERT INTO km_h3_agg (h3_index, hour_of_day, direction_bin, n,"
                " lowest_fixtime, highest_fixtime) VALUES (%s, 8, 0, 1, now(), now())",
                (CELL,),
            )
            cur.execute(
                "INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id)"
                " VALUES ('h3', '__test__', -9004, 1)"
            )
            cur.execute(
                "INSERT INTO km_devices (server_id, device_id, h3_enabled)"
                " VALUES ('__test__', -9004, true)"
            )
        if mark:
            cur.execute(f"COMMENT ON TABLE km_h3_stats IS 'mode {mark}'")
    db.commit()


def _setting(db, value):
    with db.cursor() as cur:
        cur.execute(
            "INSERT INTO km_settings (key, value) VALUES ('fuposta.h3_mode', %s)"
            " ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            (value,),
        )
    db.commit()


def _state(db):
    """(statistics rows, aggregate rows, cursors, mark)"""
    with db.cursor() as cur:
        cur.execute(
            "SELECT (SELECT count(*) FROM km_h3_stats), (SELECT count(*) FROM km_h3_agg),"
            " (SELECT count(*) FROM system_cursors WHERE worker_name = 'h3'),"
            " obj_description('km_h3_stats'::regclass, 'pg_class')"
        )
        return cur.fetchone()


def _start(db, monkeypatch):
    """main() up to the end of its first pass; returns the mode the heartbeat reported."""
    beats = []

    def heartbeat(conn, enabled_count, mode, busy):
        beats.append(mode)
        ingestor._stop = True  # tasks submitted after this return at once

    monkeypatch.setattr(ingestor, "_stop", False)
    monkeypatch.setattr(ingestor, "connect_with_retry", lambda: db)
    # the schema is there, and the rest of the start-up is not under test
    for name in ("apply_schema", "reconcile_prerolls", "prepare_rules", "finish_rolling"):
        monkeypatch.setattr(ingestor, name, lambda *a: None)
    monkeypatch.setattr(ingestor, "claim_rebuild_job", lambda conn: None)
    monkeypatch.setattr(ingestor, "check_changes", lambda *a: 0)
    monkeypatch.setattr(ingestor, "heartbeat", heartbeat)

    def failed(secs):
        raise AssertionError("the first pass ran into a database error")

    monkeypatch.setattr(ingestor, "_sleep_interruptible", failed)
    ingestor.main()
    return beats[0]


def test_heavy_data_without_a_mark_is_kept(db, monkeypatch):
    _seed(db, "heavy")
    _setting(db, "heavy")
    assert _start(db, monkeypatch) == "heavy"
    assert _state(db) == (1, 1, 1, "mode heavy")


def test_second_start_in_heavy_empties_nothing(db, monkeypatch):
    _seed(db, "heavy", mark="heavy")
    _setting(db, "heavy")
    _start(db, monkeypatch)
    _start(db, monkeypatch)
    assert _state(db) == (1, 1, 1, "mode heavy")


@pytest.mark.parametrize("mark", [None, "light"])
def test_switch_to_heavy_while_down_is_carried_out(db, monkeypatch, mark):
    _seed(db, "light", mark=mark)
    _setting(db, "heavy")
    assert _start(db, monkeypatch) == "heavy"
    assert _state(db) == (0, 0, 0, "mode heavy")


@pytest.mark.parametrize("mark", [None, "heavy"])
def test_switch_to_light_while_down_drops_the_fine_head_only(db, monkeypatch, mark):
    _seed(db, "heavy", mark=mark)
    _setting(db, "light")
    assert _start(db, monkeypatch) == "light"
    assert _state(db) == (0, 1, 1, "mode light")


def test_nothing_built_takes_the_setting(db, monkeypatch):
    _setting(db, "heavy")
    assert _start(db, monkeypatch) == "heavy"
    assert _state(db) == (0, 0, 0, "mode heavy")


@pytest.mark.parametrize("mark, setting", [("heavy", "bogus"), ("bogus", "light")])
def test_unknown_value_empties_nothing(db, monkeypatch, mark, setting):
    _seed(db, "heavy", mark=mark)
    _setting(db, setting)
    _start(db, monkeypatch)
    assert _state(db)[:3] == (1, 1, 1)


def test_failure_inside_the_switch_leaves_data_and_mark(db, monkeypatch):
    _seed(db, "light", mark="light")

    def fail(cur, mode):
        cur.execute("SELECT 1/0")

    monkeypatch.setattr(ingestor, "set_mode_mark", fail)
    with pytest.raises(psycopg2.errors.DivisionByZero):
        ingestor.do_mode_switch(db, "light", "heavy")
    db.rollback()
    assert _state(db) == (0, 1, 1, "mode light")


def test_rebuild_and_rules_comment_leave_the_mark(db, monkeypatch):
    _seed(db, "heavy", mark="heavy")
    ingestor.set_rules(db, "rolling")
    monkeypatch.setattr(ingestor, "finish_job", lambda *a: None)
    ingestor.run_rebuild(db, 0)
    assert _state(db) == (0, 0, 0, "mode heavy")
    assert ingestor.rules_state(db) == (ingestor.RULES_VERSION, "done")
