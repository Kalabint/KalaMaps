"""GET /api/health: 200 while the ingestor beats, 503 when stale, missing or the DB fails."""

import contextlib
import os
import sys
import types

import psycopg2
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.modules.setdefault("db", types.SimpleNamespace(get_conn=None))

import fuposta  # noqa: E402


class _Cur:
    def __init__(self, row):
        self.row = row
        self.sql = []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.sql.append(sql)

    def fetchone(self):
        return self.row


class _Conn:
    def __init__(self, row):
        self.cur = _Cur(row)
        self.rolled_back = False

    def cursor(self):
        return self.cur

    def rollback(self):
        self.rolled_back = True


def _serve(monkeypatch, row=None, error=None):
    conn = _Conn(row)

    @contextlib.contextmanager
    def fake_get_conn():
        if error:
            raise error
        yield conn

    monkeypatch.setattr(fuposta, "get_conn", fake_get_conn)
    return conn


def _get():
    return fuposta.app.test_client().get("/api/health")


def test_ok_when_ingestor_beats(monkeypatch):
    conn = _serve(monkeypatch, row=(4.8,))
    r = _get()
    assert r.status_code == 200
    assert r.get_json() == {"status": "ok", "ingestor_age_s": 4.8}
    assert "statement_timeout" in conn.cur.sql[0]
    assert conn.rolled_back


def test_stale_past_threshold(monkeypatch):
    _serve(monkeypatch, row=(fuposta.HEALTH_STALE_S + 1,))
    r = _get()
    assert r.status_code == 503
    assert r.get_json()["status"] == "stale"


def test_just_inside_threshold_is_ok(monkeypatch):
    _serve(monkeypatch, row=(fuposta.HEALTH_STALE_S - 1,))
    assert _get().status_code == 200


def test_missing_row_is_stale(monkeypatch):
    _serve(monkeypatch, row=None)
    r = _get()
    assert r.status_code == 503
    assert r.get_json() == {"status": "stale", "ingestor_age_s": None}


@pytest.mark.parametrize(
    "err", [psycopg2.OperationalError("down"), psycopg2.errors.QueryCanceled("timeout")]
)
def test_db_error(monkeypatch, err):
    _serve(monkeypatch, error=err)
    r = _get()
    assert r.status_code == 503
    assert r.get_json() == {"status": "db_error", "ingestor_age_s": None}
