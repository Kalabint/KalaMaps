"""Unit tests for pruner.process_device_incremental — the front decision table.

Pins the two fixes so they cannot regress:

  - despiked None            -> NO-OP (no band, no state write). "No cap" here let a
                                rebuild-race first-touch commit an empty band at the
                                live edge and GREATEST-merge a never-regressing front
                                months above the data (devices 21/42/43/45).
  - dead-device first touch  -> anchors at ceiling - INITIAL_S, prunes one band, ARMS
                                the front. Anchored at horizon - INITIAL_S it started
                                above the ceiling, returned before save_state, and the
                                device ground through the slow prune_gaps path forever.
  - live-device first touch  -> unchanged: ceiling ~ horizon, same anchor as before.
  - armed at ceiling         -> NO-OP (steady state for a dead device).
  - front above ceiling      -> NO-OP (a poisoned row stays frozen; repair is manual —
                                save_state's GREATEST merge means code cannot lower it).

DB access is faked: loader_despiked / load_state / prune_band / save_state are
monkeypatched (plain module functions); calls are recorded for assertion.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

NOW = 1_800_000_000.0
HORIZON = NOW - pruner.HORIZON_S
TIERS = []


class FakeKm:
    def commit(self):
        pass


def _run(monkeypatch, despiked, state, band_kept=5):
    calls = {"prune_band": [], "save_state": []}
    monkeypatch.setattr(pruner, "loader_despiked", lambda km, s, d: despiked)
    monkeypatch.setattr(pruner, "load_state", lambda km, s, d: (0, state))

    def fake_prune_band(km, s, d, lo, hi, tiers):
        calls["prune_band"].append((lo, hi))
        return band_kept, 123, hi

    def fake_save_state(km, s, d, max_id, band_end, extra):
        calls["save_state"].append(band_end)

    monkeypatch.setattr(pruner, "prune_band", fake_prune_band)
    monkeypatch.setattr(pruner, "save_state", fake_save_state)
    result = pruner.process_device_incremental(FakeKm(), "srv", 1, TIERS, NOW)
    return result, calls


def test_despiked_none_is_a_noop(monkeypatch):
    (kept, behind), calls = _run(monkeypatch, despiked=None, state={})
    assert (kept, behind) == (0, False)
    assert calls["prune_band"] == []
    assert calls["save_state"] == []


def test_dead_device_first_touch_arms_at_ceiling(monkeypatch):
    dead_ceiling = HORIZON - 400 * 86400  # data ended over a year ago
    (kept, behind), calls = _run(monkeypatch, despiked=dead_ceiling, state={})
    assert kept == 5
    assert behind is False
    assert calls["prune_band"] == [(dead_ceiling - pruner.INITIAL_S, dead_ceiling)]
    assert calls["save_state"] == [dead_ceiling]  # front armed AT the ceiling


def test_live_device_first_touch_anchors_below_horizon(monkeypatch):
    (kept, _behind), calls = _run(monkeypatch, despiked=HORIZON + 100, state={})
    assert kept == 5
    assert calls["prune_band"] == [(HORIZON - pruner.INITIAL_S, HORIZON)]


def test_armed_at_ceiling_is_a_noop(monkeypatch):
    ceiling = HORIZON - 400 * 86400
    (kept, behind), calls = _run(monkeypatch, despiked=ceiling, state={"last_fixtime": ceiling})
    assert (kept, behind) == (0, False)
    assert calls["prune_band"] == []


def test_front_above_ceiling_stays_frozen(monkeypatch):
    ceiling = HORIZON - 400 * 86400
    (kept, behind), calls = _run(monkeypatch, despiked=ceiling, state={"last_fixtime": HORIZON})
    assert (kept, behind) == (0, False)
    assert calls["prune_band"] == []
    assert calls["save_state"] == []


def test_behind_front_prunes_one_band_and_reports_behind(monkeypatch):
    front = HORIZON - 40 * 86400  # 40 d behind, band is BACKFILL_DAYS (14 d)
    (kept, behind), calls = _run(monkeypatch, despiked=HORIZON + 100, state={"last_fixtime": front})
    assert kept == 5
    assert behind is True  # band_end_cap < ceiling: more history below
    assert calls["prune_band"] == [(front, front + pruner.BACKFILL_DAYS * 86400)]
