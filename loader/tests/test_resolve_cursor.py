"""Unit tests for loader._resolve_cursor — the forward sweep cursor decision.

The grow re-sweep (effective_floor < MIN(fixtime) -> reset to floor) has never
fired live; these tests pin the decision table so the condition is trusted
before the action ever runs on a real device:

  - unarmed + no frontier      -> start at effective_floor
  - unarmed + despiked frontier -> start at the frontier (no needless re-sweep)
  - armed                       -> cursor untouched
  - grow (floor < MIN)          -> reset to floor, even over an armed cursor
  - real_low clamp              -> a window floor below the device's real data
                                   does NOT fire a grow on the empty range
  - the resolved cursor is persisted to km_loader_state

DB access is faked: load_state / position_extent are monkeypatched (they are
plain module functions) and `km` records the persist INSERT's params.
"""

import os
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import loader  # noqa: E402

T = datetime  # naive UTC, matching the loader's fixtime convention

FLOOR = T(2026, 1, 1)
LOW = T(2025, 6, 1)  # a device's real earliest
MID = T(2026, 3, 1)
HIGH = T(2026, 6, 1)


class FakeCursor:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.log.append((" ".join(sql.split()), params))


class FakeKm:
    def __init__(self):
        self.executed = []
        self.commits = 0

    def cursor(self):
        return FakeCursor(self.executed)

    def commit(self):
        self.commits += 1


def _resolve(monkeypatch, state, extent_lo, window_start, real_low):
    """Run _resolve_cursor against a faked DB; returns (cursor, persisted params)."""
    monkeypatch.setattr(loader, "load_state", lambda km, s, d: state)
    monkeypatch.setattr(loader, "position_extent", lambda km, s, d: (extent_lo, None))
    km = FakeKm()
    cursor = loader._resolve_cursor(km, "traccar", 1, window_start, real_low)
    inserts = [p for sql, p in km.executed if "INSERT INTO km_loader_state" in sql]
    assert len(inserts) == 1 and km.commits == 1
    return cursor, inserts[0]


def test_unarmed_no_frontier_starts_at_floor(monkeypatch):
    cursor, params = _resolve(monkeypatch, None, None, FLOOR, None)
    assert cursor == FLOOR
    assert params == ("traccar", 1, FLOOR)


def test_unarmed_with_despiked_frontier_starts_there(monkeypatch):
    # a device loaded under the old model is caught up at its frontier — no re-sweep
    state = {
        "backfill_at": None,
        "despiked_fixtime": MID,
        "despiked_id": 7,
        "earliest_fixtime": None,
    }
    cursor, _ = _resolve(monkeypatch, state, FLOOR, FLOOR, None)
    assert cursor == MID


def test_armed_cursor_is_kept(monkeypatch):
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": MID,
        "despiked_id": 7,
        "earliest_fixtime": None,
    }
    cursor, _ = _resolve(monkeypatch, state, FLOOR, FLOOR, None)
    assert cursor == HIGH


def test_grow_resets_an_armed_cursor_to_the_new_floor(monkeypatch):
    # coverage now reaches below the loaded block (floor < MIN(fixtime)):
    # re-sweep from the floor even though the cursor was armed near the target
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
    }
    cursor, params = _resolve(monkeypatch, state, extent_lo=MID, window_start=FLOOR, real_low=None)
    assert cursor == FLOOR
    assert params == ("traccar", 1, FLOOR)


def test_real_low_clamps_the_floor_no_grow_on_empty_range(monkeypatch):
    # window floor predates the device's real data; loaded block starts at the
    # real earliest -> effective_floor = real_low = MIN, so NO grow fires
    # (the old swept_floor stall guard, now explicit)
    early_window = T(2024, 1, 1)  # below the device's real earliest
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
    }
    cursor, _ = _resolve(monkeypatch, state, extent_lo=LOW, window_start=early_window, real_low=LOW)
    assert cursor == HIGH  # armed cursor untouched — no re-sweep of nothing


def test_grow_fires_when_real_low_reaches_below_loaded_block(monkeypatch):
    # now-all device whose loaded block starts above its real earliest
    # (e.g. it was loaded under a window): floor = real_low < MIN -> grow
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
    }
    cursor, _ = _resolve(monkeypatch, state, extent_lo=MID, window_start=LOW, real_low=LOW)
    assert cursor == LOW


def test_no_positions_yet_means_no_grow(monkeypatch):
    # empty buffer (plo None): nothing loaded, nothing to grow below
    cursor, _ = _resolve(monkeypatch, None, None, FLOOR, LOW)
    assert cursor == FLOOR
