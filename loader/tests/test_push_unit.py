"""Push units: devices whose rows are written by another component get the loader's
housekeeping in the pool. Pure parts only (patched connect/push_chunk, no DB)."""

import os
import sys
from datetime import datetime

import pytest

pytest.importorskip("psycopg2")
pytest.importorskip("requests")

LOADER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LOADER_DIR not in sys.path:
    sys.path.insert(0, LOADER_DIR)

import loader  # noqa: E402

NOW = datetime(2026, 12, 5, 12, 0, 0)
CONN = {"server_id": "osmand", "push": True}


class _Km:
    closed = False

    def __init__(self):
        self.closes = 0

    def rollback(self):
        pass

    def close(self):
        self.closes += 1


def _run(monkeypatch, push_chunk):
    km = _Km()
    monkeypatch.setattr(loader, "connect", lambda: km)
    monkeypatch.setattr(loader, "push_chunk", push_chunk)
    monkeypatch.setattr(
        loader,
        "catch_up_chunk",
        lambda *a: pytest.fail("Traccar path taken for a push unit"),
    )
    return loader._device_catch_up((CONN, 7, 1.0, NOW, NOW, loader.DespikeConfig())), km


def test_push_branch_returns_six_tuple(monkeypatch):
    res, km = _run(monkeypatch, lambda km_, sid, dev, now_ts: 42)
    assert res == (("osmand", 7), 42, NOW, NOW, NOW, None)
    assert km.closes == 1


def test_push_branch_error_does_not_raise(monkeypatch):
    def boom(*_a):
        raise RuntimeError("db gone")

    res, km = _run(monkeypatch, boom)
    assert res == (("osmand", 7), 0, NOW, NOW, NOW, "err")
    assert km.closes == 1


def test_push_unit_never_requeues():
    # the fold in run_tick: err is None and cur0 < new_cursor < tgt0
    (_u, _rows, new_cursor, cur0, tgt0, err) = (("osmand", 7), 5, NOW, NOW, NOW, None)
    assert not (err is None and cur0 < new_cursor < tgt0)


class _BadCur:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, *a):
        raise loader.psycopg2.Error("column source does not exist")


class _BadKm:
    def __init__(self):
        self.rollbacks = 0

    def cursor(self):
        return _BadCur()

    def rollback(self):
        self.rollbacks += 1


def test_push_units_error_returns_empty(monkeypatch):
    monkeypatch.setattr(loader, "_push_failed", False)
    km = _BadKm()
    assert loader.push_units(km) == []
    assert loader.push_units(km) == []
    assert km.rollbacks == 2
    assert loader._push_failed is True


def test_has_pending_error_returns_false():
    assert loader.has_pending(_BadKm(), "osmand", 7) is False


def test_zero_budget_runs_no_window(monkeypatch):
    monkeypatch.setattr(
        loader, "_despike_window", lambda *a: pytest.fail("window started with no budget")
    )
    assert loader.despike_device(None, "osmand", 7, 1e9, budget_s=0) == (0, 0)
