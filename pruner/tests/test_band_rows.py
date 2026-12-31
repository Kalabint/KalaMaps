"""The second bound on a band, BAND_ROWS (pruner._band_end, pruner._band_start): a band ends
at a fixtime, so no instant is split, and every walk moves on."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from test_context_cap import T0, Db  # noqa: E402

import pruner  # noqa: E402


def _db(monkeypatch, seconds, cap):
    rows = [(i + 1, T0 + t, 8.0, 47.0, pruner._ts(T0 + t)) for i, t in enumerate(seconds)]
    db = Db(monkeypatch, rows, cap=10)
    monkeypatch.setattr(pruner, "BAND_ROWS", cap)
    return db


def test_a_band_within_the_bound_keeps_its_bounds(monkeypatch):
    db = _db(monkeypatch, range(5), 5)
    assert pruner._band_end(db, "s", 1, T0, T0 + 100) == T0 + 100
    assert pruner._band_start(db, "s", 1, T0, T0 + 100) == T0
    # no rows at all
    assert pruner._band_end(db, "s", 1, T0 + 50, T0 + 60) == T0 + 60
    assert pruner._band_start(db, "s", 1, T0 + 50, T0 + 60) == T0 + 50


def test_a_band_ends_at_the_first_row_past_the_bound(monkeypatch):
    db = _db(monkeypatch, range(10), 4)
    assert pruner._band_end(db, "s", 1, T0, T0 + 100) == T0 + 4
    assert pruner._band_start(db, "s", 1, T0, T0 + 100) == T0 + 6


def test_one_instant_is_not_split(monkeypatch):
    db = _db(monkeypatch, [0, 1, 2, 2, 2, 3], 3)
    # the end is exclusive: all three rows of second 2 are the next band's
    assert pruner._band_end(db, "s", 1, T0, T0 + 100) == T0 + 2


def test_a_walk_moves_on_where_one_instant_holds_a_whole_band(monkeypatch):
    db = _db(monkeypatch, [0, 0, 0, 0, 1], 2)
    end = pruner._band_end(db, "s", 1, T0, T0 + 100)
    assert T0 < end < T0 + 1
    start = pruner._band_start(db, "s", 1, T0 - 10, T0 + 0.5)
    assert start == T0
