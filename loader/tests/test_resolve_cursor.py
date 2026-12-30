"""Unit tests for loader._resolve_cursor — the forward sweep cursor decision.

The grow re-sweep (effective_floor < MIN(fixtime) -> reset to floor) has never
fired live; these tests pin the decision table so the condition is trusted
before the action ever runs on a real device:

  - unarmed + no frontier      -> start at effective_floor
  - unarmed + despiked frontier -> start at the frontier (no needless re-sweep)
  - armed                       -> cursor untouched
  - grow (floor < MIN)          -> reset to floor, even over an armed cursor
  - grow_floor guard            -> a floor already swept from does NOT re-fire
                                   (a floor inside a data gap would otherwise
                                   loop forever); a floor BELOW grow_floor does
  - real_low clamp              -> a window floor below the device's real data
                                   does NOT fire a grow on the empty range
  - the resolved cursor is persisted to km_loader_state; grow_floor is stamped
    only when the sweep launches from the floor

DB access is faked: load_state / position_extent are monkeypatched (they are
plain module functions) and `km` records the persist INSERT's params.
"""

import os
import sys
from datetime import datetime, timedelta, timezone

import pytest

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
    assert params == ("traccar", 1, FLOOR, FLOOR)  # launches from floor -> stamps grow_floor


def test_unarmed_with_despiked_frontier_starts_there(monkeypatch):
    # a device loaded under the old model is caught up at its frontier — no re-sweep
    state = {
        "backfill_at": None,
        "despiked_fixtime": MID,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": None,
    }
    cursor, _ = _resolve(monkeypatch, state, FLOOR, FLOOR, None)
    assert cursor == MID


def test_armed_cursor_is_kept(monkeypatch):
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": MID,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": None,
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
        "grow_floor": None,
    }
    cursor, params = _resolve(monkeypatch, state, extent_lo=MID, window_start=FLOOR, real_low=None)
    assert cursor == FLOOR
    assert params == ("traccar", 1, FLOOR, FLOOR)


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
        "grow_floor": None,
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
        "grow_floor": None,
    }
    cursor, _ = _resolve(monkeypatch, state, extent_lo=MID, window_start=LOW, real_low=LOW)
    assert cursor == LOW


def test_no_positions_yet_means_no_grow(monkeypatch):
    # empty buffer (plo None): nothing loaded, nothing to grow below
    cursor, _ = _resolve(monkeypatch, None, None, FLOOR, LOW)
    assert cursor == FLOOR


def test_grow_does_not_refire_from_an_already_swept_floor(monkeypatch):
    # THE data-gap loop: floor < MIN because Traccar simply has no data there —
    # the sweep already ran from this floor (grow_floor == floor) and inserted
    # nothing. Without the guard this re-fired every tick (2%<->4% bar wobble).
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": FLOOR,
    }
    cursor, params = _resolve(monkeypatch, state, extent_lo=MID, window_start=FLOOR, real_low=None)
    assert cursor == HIGH  # armed cursor untouched
    assert params == ("traccar", 1, HIGH, None)  # mid-sweep persist keeps grow_floor


def test_grow_refires_when_coverage_extends_below_grow_floor(monkeypatch):
    # admin widens coverage: the new floor undercuts every floor swept so far
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": FLOOR,
    }
    cursor, params = _resolve(monkeypatch, state, extent_lo=MID, window_start=LOW, real_low=None)
    assert cursor == LOW
    assert params == ("traccar", 1, LOW, LOW)


def test_sliding_window_floor_above_grow_floor_never_refires(monkeypatch):
    # the daily case after one gap sweep: the window floor slides UP past the
    # stamped grow_floor; floor < MIN still holds (the gap) but no reset
    later_floor = T(2026, 1, 15)  # floor slid up, still below MIN
    state = {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": FLOOR,
    }
    cursor, _ = _resolve(monkeypatch, state, extent_lo=MID, window_start=later_floor, real_low=None)
    assert cursor == HIGH


# --- grow_floor after a trim (trim_windows / retention / bootstrap healing) ---------------

PROC = T(2024, 8, 24, 11, 54, 48)  # reap bound of a trimmed device


class SimKm:
    """A tiny in-memory km_loader_state for one device: just grow_floor, with the
    UPDATE ... GREATEST statement of _trim_one and the INSERT of _resolve_cursor applied."""

    def __init__(self, grow_floor):
        self.grow_floor = grow_floor
        self.updates = 0
        self.commits = 0

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        sql = " ".join(sql.split())
        if sql.startswith("UPDATE km_loader_state SET grow_floor = GREATEST"):
            self.updates += 1
            upto = params[1]
            self.grow_floor = upto if self.grow_floor is None else max(self.grow_floor, upto)
        elif "INSERT INTO km_loader_state" in sql:
            launched = params[3]
            if launched is not None:
                self.grow_floor = (
                    launched if self.grow_floor is None else min(self.grow_floor, launched)
                )

    def commit(self):
        self.commits += 1


def _state(grow_floor):
    return {
        "backfill_at": HIGH,
        "despiked_fixtime": HIGH,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": grow_floor,
    }


def _resolve_sim(monkeypatch, km, extent_lo, floor):
    monkeypatch.setattr(loader, "load_state", lambda k, s, d: _state(km.grow_floor))
    monkeypatch.setattr(loader, "position_extent", lambda k, s, d: (extent_lo, None))
    return loader._resolve_cursor(km, "traccar", 1, floor, None)


def test_trim_then_widen_fires_exactly_one_grow(monkeypatch):
    loaded_from = T(2023, 6, 25)
    km = SimKm(loaded_from)  # all-loaded: swept from the device's real start
    monkeypatch.setattr(loader, "reap_below", lambda *a: (10, PROC))
    assert loader._trim_one(km, "traccar", 1, PROC) == 10
    assert km.grow_floor == PROC
    # back to "all": floor = real_low, raw MIN is now above PROC -> one grow
    assert _resolve_sim(monkeypatch, km, PROC, loaded_from) == loaded_from
    assert km.grow_floor == loaded_from
    # the re-sweep refilled to the floor: no second grow, cursor stays armed
    assert _resolve_sim(monkeypatch, km, loaded_from, loaded_from) == HIGH


def test_sliding_window_after_trim_fires_no_grow(monkeypatch):
    km = SimKm(T(2023, 6, 25))
    monkeypatch.setattr(loader, "reap_below", lambda *a: (10, PROC))
    loader._trim_one(km, "traccar", 1, PROC)
    window_floor = PROC + timedelta(days=7)  # window floor stays above the reap bound
    assert _resolve_sim(monkeypatch, km, PROC, window_floor) == HIGH
    assert km.grow_floor == PROC


def test_trim_without_deletion_leaves_grow_floor(monkeypatch):
    km = SimKm(T(2023, 6, 25))
    monkeypatch.setattr(loader, "reap_below", lambda *a: (0, PROC))
    loader._trim_one(km, "traccar", 1, PROC)
    assert km.updates == 0 and km.grow_floor == T(2023, 6, 25)


def test_trim_never_lowers_grow_floor_and_fills_null(monkeypatch):
    monkeypatch.setattr(loader, "reap_below", lambda *a: (3, PROC))
    km = SimKm(T(2025, 1, 1))
    loader._trim_one(km, "traccar", 1, PROC)
    assert km.grow_floor == T(2025, 1, 1)
    km = SimKm(None)
    loader._trim_one(km, "traccar", 1, PROC)
    assert km.grow_floor == PROC


def test_push_unit_trim_touches_no_loader_state(monkeypatch):
    km = SimKm(None)
    monkeypatch.setattr(loader, "reap_below", lambda *a: (5, PROC))
    assert loader._trim_one(km, "push", 9, PROC, push=True) == 5
    assert km.updates == 0


def test_reap_below_returns_count_and_bound(monkeypatch):
    class Cur(FakeCursor):
        rowcount = 4

        def fetchone(self):
            return (T(2024, 1, 1).replace(tzinfo=timezone.utc).timestamp(), 1.0)

    class Km(FakeKm):
        def cursor(self):
            return Cur(self.executed)

    n, upto = loader.reap_below(Km(), "traccar", 1, T(2025, 1, 1))
    assert (n, upto) == (4, T(2024, 1, 1))  # min(cutoff, verified_to)

    class NoRow(Cur):
        def fetchone(self):
            return None

    class Km2(FakeKm):
        def cursor(self):
            return NoRow(self.executed)

    assert loader.reap_below(Km2(), "traccar", 1, T(2025, 1, 1)) == (0, None)


def test_retention_never_touches_grow_floor(monkeypatch):
    km = FakeKm()
    monkeypatch.setattr(loader, "data_sources", lambda k: [{"server_id": "traccar"}])
    monkeypatch.setattr(loader, "server_devices", lambda k, s: [1])
    monkeypatch.setattr(loader, "push_units", lambda k: [("push", 2)])
    monkeypatch.setattr(loader, "reap_below", lambda *a: (6, PROC))
    loader.retention(km, 30)
    assert not any("grow_floor" in sql for sql, _ in km.executed)


NOW = T(2026, 12, 12)
WINDOW = timedelta(days=30)


class HealKm:
    """Applies HEAL_GROW_FLOOR_SQL's semantics to
    {dev: (grow_floor, raw_min, pruned_fixtimes, coverage_window)}; `missing` = tables absent."""

    def __init__(self, devs, missing=False):
        self.devs = devs
        self.missing = missing
        self.rows = []
        self.queried_heal = False
        self._last = None

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        if "to_regclass" in sql:
            self._last = (None, None, None) if self.missing else ("a", "b", "c")
            return
        assert sql is loader.HEAL_GROW_FLOOR_SQL and not self.missing
        self.queried_heal = True
        self.rows = []
        for dev, (gf, raw_min, pruned, cov) in self.devs.items():
            if cov is None or raw_min is None:
                continue
            to = min(raw_min, NOW - cov - params[0])
            if gf is not None and to <= gf:
                continue
            if any(p < to and (gf is None or p >= gf) for p in pruned):
                self.rows.append(("traccar", dev, gf, to))
                self.devs[dev] = (to, raw_min, pruned, cov)

    def fetchone(self):
        return self._last

    def fetchall(self):
        return self.rows

    def commit(self):
        pass


def test_heal_raises_trimmed_window_device_and_is_idempotent():
    km = HealKm(
        {
            31: (T(2023, 6, 25), PROC, [T(2023, 7, 1), T(2024, 1, 1)], WINDOW),  # trimmed
            32: (T(2023, 6, 25), T(2023, 6, 25), [T(2023, 7, 1)], WINDOW),  # untrimmed
            33: (T(2024, 8, 1), PROC, [T(2023, 7, 1)], WINDOW),  # archive only below grow_floor
        }
    )
    assert [r[1] for r in loader.heal_grow_floor(km)] == [31]
    assert km.devs[31][0] == PROC
    assert loader.heal_grow_floor(km) == []


def test_heal_leaves_all_device_with_retention_alone(monkeypatch):
    # an All device whose raw retention() reaped: km_pruned below raw_min by design
    all_dev = (T(2023, 6, 25), PROC, [T(2023, 7, 1)], None)
    km = HealKm({40: all_dev})
    assert loader.heal_grow_floor(km) == [] and km.devs[40] == all_dev
    assert loader.heal_grow_floor(km) == []  # and on a second start


def test_heal_caps_at_trim_bound_so_no_grow_after_a_data_gap(monkeypatch):
    # raw_min sits far above the window floor (data gap): heal must not exceed the trim bound
    raw_min = NOW - timedelta(days=5)
    km = HealKm({41: (T(2023, 6, 25), raw_min, [T(2023, 7, 1)], WINDOW)})
    rows = loader.heal_grow_floor(km)
    bound = NOW - WINDOW - loader.TRIM_TRAIL
    assert rows[0][3] == bound < NOW - WINDOW  # healed value below the window floor
    # the next resolve for that window floor fires no grow
    sim = SimKm(bound)
    assert _resolve_sim(monkeypatch, sim, raw_min, NOW - WINDOW) == HIGH


def test_heal_returns_empty_when_archive_table_missing():
    km = HealKm({31: (T(2023, 6, 25), PROC, [T(2023, 7, 1)], WINDOW)}, missing=True)
    assert loader.heal_grow_floor(km) == [] and not km.queried_heal


def test_retention_all_device_no_grow_across_restart(monkeypatch):
    # retention reaps (grow_floor untouched), heal skips All devices: resolve stays armed
    km = SimKm(T(2023, 6, 25))
    monkeypatch.setattr(loader, "data_sources", lambda k: [{"server_id": "traccar"}])
    monkeypatch.setattr(loader, "server_devices", lambda k, s: [1])
    monkeypatch.setattr(loader, "push_units", lambda k: [])
    monkeypatch.setattr(loader, "reap_below", lambda *a: (6, PROC))
    loader.retention(km, 30)
    assert km.grow_floor == T(2023, 6, 25)
    assert _resolve_sim(monkeypatch, km, PROC, T(2023, 6, 25)) == HIGH


def test_heartbeat_detail_carries_retention_days(monkeypatch):
    monkeypatch.setattr(loader, "_busy", lambda: {})
    on = {"tick_s": 5.0, "retention_enabled": True, "retention_days": 365.0}
    off = {"tick_s": 5.0, "retention_enabled": False, "retention_days": 365.0}
    assert loader.heartbeat_detail(on, [1], [], None)["retention_days"] == 365.0
    d = loader.heartbeat_detail(off, [1], [], (7, "k", {}))
    assert d["retention_days"] is None and d["current_job"] == 7


@pytest.mark.parametrize("window", [None, timedelta(days=30)])
def test_a_device_switched_on_again_goes_on_where_it_stopped(monkeypatch, window):
    # off for far longer than a chunk: the cursor stands at the last day loaded, the rows
    # below it stayed, and Traccar has gained positions since. A window that starts past the
    # cursor changes nothing: the days between are fetched all the same
    now = datetime(2026, 9, 1, tzinfo=timezone.utc)
    stopped, newest = T(2026, 6, 1), T(2026, 9, 1)
    state = {
        "backfill_at": stopped,
        "despiked_fixtime": stopped,
        "despiked_id": 7,
        "earliest_fixtime": None,
        "grow_floor": LOW,
    }
    monkeypatch.setattr(loader, "catch_up_target", lambda km, s, d: (newest, False))
    monkeypatch.setattr(loader, "ensure_real_low", lambda km, conn, d: LOW)
    monkeypatch.setattr(loader, "coverage_window", lambda km, s, d: window)
    monkeypatch.setattr(loader, "load_state", lambda km, s, d: state)
    monkeypatch.setattr(loader, "position_extent", lambda km, s, d: (LOW, stopped))
    assert newest - stopped > loader.FETCH_WINDOW
    cursor, target, _prio = loader.catch_up_status(FakeKm(), {"server_id": "traccar"}, 1, now)
    assert (cursor, target) == (stopped, newest)
