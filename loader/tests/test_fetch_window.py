"""fetch_window — one /api/positions window, complete even when Traccar cuts it.

Traccar answers /api/positions?deviceId&from&to with at most report.maxPositions
rows (50000 by default), oldest first, and gives no sign when it cut the answer.
The loader used to move on to the next window regardless, so a window holding
more fixes than the cap lost its tail. fetch_window continues a large answer
from its last fix time until one comes back short. The fake below is that
endpoint: inclusive from/to, ordered by fix time, capped.
"""

import os
import sys
import weakref
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

T0 = datetime(2026, 3, 1, tzinfo=timezone.utc)
CONN = {"server_id": "t", "api_url": "http://traccar.invalid/api", "token": "x"}


def _positions(n, step_s=1.0, start=T0):
    return [
        {"id": i + 1, "fixTime": (start + timedelta(seconds=i * step_s)).isoformat()}
        for i in range(n)
    ]


def _fake_traccar(monkeypatch, stored, cap):
    """Serve `stored` the way Traccar does; returns the list of requests made."""
    calls = []

    def get(conn, path, params=None):
        assert path == "/positions"
        assert "limit" not in params  # from/to are the only bound, ever
        calls.append(params)
        frm = datetime.fromisoformat(params["from"])
        to = datetime.fromisoformat(params["to"])
        hit = [p for p in stored if frm <= datetime.fromisoformat(p["fixTime"]) <= to]
        hit.sort(key=lambda p: (p["fixTime"], p["id"]))
        return hit[:cap]

    monkeypatch.setattr(loader, "traccar_get", get)
    return calls


def _ids(batches):
    return {p["id"] for b in batches for p in b}


def test_short_answer_is_one_request(monkeypatch):
    stored = _positions(40)
    calls = _fake_traccar(monkeypatch, stored, cap=50000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 1000)
    batches = list(loader.fetch_window(CONN, 7, T0, T0 + timedelta(days=7)))
    assert len(calls) == 1
    assert _ids(batches) == {p["id"] for p in stored}


def test_cut_answer_is_continued_to_the_end(monkeypatch):
    stored = _positions(2500)
    calls = _fake_traccar(monkeypatch, stored, cap=1000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 1000)
    batches = list(loader.fetch_window(CONN, 7, T0, T0 + timedelta(days=7)))
    # Without the continuation only the first 1000 would arrive.
    assert _ids(batches) == {p["id"] for p in stored}
    # Each continuation starts ON the previous last fix time (one row repeated).
    assert calls[1]["from"] == stored[999]["fixTime"]
    assert len(calls) == 3
    assert all(c["to"] == calls[0]["to"] for c in calls)


def test_rows_sharing_the_last_fix_time_are_not_lost(monkeypatch):
    # The cut falls inside a group of rows with one fix time: starting the
    # continuation after that time would drop the ones Traccar had not sent yet.
    stored = _positions(1200)
    for p in stored[998:1003]:
        p["fixTime"] = stored[998]["fixTime"]
    _fake_traccar(monkeypatch, stored, cap=1000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 1000)
    batches = list(loader.fetch_window(CONN, 7, T0, T0 + timedelta(days=7)))
    assert _ids(batches) == {p["id"] for p in stored}


def test_complete_large_answer_costs_one_small_request(monkeypatch):
    stored = _positions(1500)
    calls = _fake_traccar(monkeypatch, stored, cap=50000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 1000)
    batches = list(loader.fetch_window(CONN, 7, T0, T0 + timedelta(days=7)))
    assert len(calls) == 2
    assert len(batches[1]) == 1  # the last row again, nothing after it
    assert _ids(batches) == {p["id"] for p in stored}


def test_full_answer_at_one_fix_time_stops(monkeypatch):
    # Nothing to step past with from/to alone: stop, do not loop.
    stored = _positions(3000, step_s=0)
    calls = _fake_traccar(monkeypatch, stored, cap=1000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 1000)
    batches = list(loader.fetch_window(CONN, 7, T0, T0 + timedelta(days=7)))
    assert len(calls) == 1
    assert len(batches) == 1


def test_zero_switches_the_continuation_off(monkeypatch):
    stored = _positions(2500)
    calls = _fake_traccar(monkeypatch, stored, cap=1000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 0)
    list(loader.fetch_window(CONN, 7, T0, T0 + timedelta(days=7)))
    assert len(calls) == 1


def test_fetch_range_upserts_every_batch(monkeypatch):
    stored = _positions(2500, step_s=600)  # ~17 days: three 7-day windows
    _fake_traccar(monkeypatch, stored, cap=1000)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 1000)
    seen = set()

    def upsert(km, server_id, device, batch):
        seen.update(p["id"] for p in batch)
        return len(batch)

    monkeypatch.setattr(loader, "_upsert_batch", upsert)
    monkeypatch.setattr(loader, "_tick", lambda: None)
    monkeypatch.setattr(loader, "beat", lambda km: None)
    loader.fetch_range(None, CONN, 7, T0, T0 + timedelta(days=18))
    assert seen == {p["id"] for p in stored}


def test_one_answer_in_memory_at_a_time(monkeypatch):
    class Answer(list):  # a list that can be watched
        pass

    stored = _positions(25)
    _fake_traccar(monkeypatch, stored, cap=10)
    monkeypatch.setattr(loader, "FULL_WINDOW_ROWS", 10)
    served, alive = loader.traccar_get, []

    def get(conn, path, params=None):
        assert not any(ref() is not None for ref in alive), "an answer outlived its upsert"
        answer = Answer(served(conn, path, params))
        alive.append(weakref.ref(answer))
        return answer

    monkeypatch.setattr(loader, "traccar_get", get)
    monkeypatch.setattr(loader, "_upsert_batch", lambda km, s, d, batch: len(batch))
    monkeypatch.setattr(loader, "beat", lambda km: None)
    total = loader.fetch_range(None, CONN, 7, T0, T0 + timedelta(days=7))
    assert total >= len(stored) and len(alive) > 2
