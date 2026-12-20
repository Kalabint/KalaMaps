"""Unit tests for db.py's stale-connection recovery.

The stats API pool held dead connections after a postgis restart
(/api/route-eta 500'd "server closed the connection
unexpectedly" until fuposta itself was restarted — the ingestor
self-heals via connect_with_retry, the API pool had no equivalent).
These tests pin the contract:

  - checkout probes the pooled connection and discards dead ones
    (putconn close=True) until a live one comes up
  - an OperationalError raised while the handler holds the connection
    discards it instead of returning it to the pool
  - a healthy round trip returns the connection to the pool intact
"""

import importlib
import os
import sys
from unittest import mock

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class FakeConn:
    def __init__(self, dead=False):
        self.dead = dead
        self.rolled_back = False

    def cursor(self):
        conn = self

        class Cur:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def execute(self, _sql):
                if conn.dead:
                    raise psycopg2.OperationalError("server closed the connection unexpectedly")

        return Cur()

    def rollback(self):
        self.rolled_back = True


class FakePool:
    """Hands out queued connections; records every putconn."""

    def __init__(self, *_args, **kwargs):
        self.kwargs = kwargs
        self.queue = []
        self.returned = []  # (conn, close)

    def getconn(self):
        return self.queue.pop(0)

    def putconn(self, conn, close=False):
        self.returned.append((conn, close))


@pytest.fixture()
def db():
    with mock.patch("psycopg2.pool.ThreadedConnectionPool", FakePool):
        sys.modules.pop("db", None)
        module = importlib.import_module("db")
    yield module
    sys.modules.pop("db", None)


def test_connections_carry_a_statement_timeout_below_gunicorns(db):
    """gunicorn kills a worker after 30 s but not its query; PostgreSQL must give up first."""
    assert db._pool.kwargs["options"] == "-c statement_timeout=25000"
    assert db.STATEMENT_TIMEOUT_MS < 30000


def test_checkout_discards_dead_connections(db):
    dead1, dead2, live = FakeConn(dead=True), FakeConn(dead=True), FakeConn()
    db._pool.queue = [dead1, dead2, live]

    with db.get_conn() as conn:
        assert conn is live

    assert db._pool.returned[:2] == [(dead1, True), (dead2, True)]
    assert db._pool.returned[2] == (live, False)
    assert live.rolled_back  # the probe's tx must not leak into the handler


def test_death_mid_handler_discards_the_connection(db):
    conn = FakeConn()
    db._pool.queue = [conn]

    with pytest.raises(psycopg2.OperationalError):
        with db.get_conn():
            raise psycopg2.OperationalError("server closed the connection unexpectedly")

    assert db._pool.returned == [(conn, True)]


def test_healthy_roundtrip_returns_to_pool(db):
    conn = FakeConn()
    db._pool.queue = [conn]

    with db.get_conn() as got:
        assert got is conn

    assert db._pool.returned == [(conn, False)]


def test_non_operational_errors_keep_the_connection(db):
    conn = FakeConn()
    db._pool.queue = [conn]

    with pytest.raises(ValueError):
        with db.get_conn():
            raise ValueError("handler bug, connection is fine")

    assert db._pool.returned == [(conn, False)]
