"""run_reprune — the loader-recovered-span self-heal (Concern B).

A pruner.reprune job carries a span the loader recovered; run_reprune delete-and-replaces
the archive over it UNCONDITIONALLY (no gap-scan tolerance decision — the recovered hole is
below that floor), bounded exactly like prune_gaps' repairs: start HORIZON_S below `from`
and cap `to` at min(despiked frontier, commit ceiling). This pins the params -> prune_band
argument mapping across the normal, despiked-clamp, above-cap, and no-despiked cases.

The claim wiring (claim_job's kind list + the main-loop dispatch branch) is DB/loop-
reachable only and not unit-pinned here, per brief. DB is faked: loader_despiked /
load_state / prune_band are plain module functions, monkeypatched.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pruner  # noqa: E402

FROM = 1_800_000_000.0
TO = FROM + 3 * 3600  # 3 h fetched window
NOW = TO + 10_000  # wall clock well past the span (ceiling's horizon term is generous)
HOLD = pruner.HORIZON_S


class FakeKm:
    def commit(self):
        pass


def _run(monkeypatch, despiked, state, band_kept=9):
    calls = []
    monkeypatch.setattr(pruner, "loader_despiked", lambda km, s, d: despiked)
    monkeypatch.setattr(pruner, "load_state", lambda km, s, d: (0, state))

    def fake_prune_band(km, s, d, lo, hi, tiers):
        calls.append((s, d, lo, hi))
        return band_kept, 123, hi

    monkeypatch.setattr(pruner, "prune_band", fake_prune_band)
    params = {"server_id": "traccar", "device_id": 54, "from": FROM, "to": TO}
    status, result = pruner.run_reprune(FakeKm(), 1, params, [], NOW)
    return status, result, calls


def test_reprune_prunes_from_minus_horizon_to_span_top(monkeypatch):
    # despiked & ceiling far above the historical span => reprune the full window, with the
    # HORIZON_S onset margin below `from`. Idle escape fires (seen_at old) so no data holdback.
    despiked = TO + 100_000
    state = {"despiked_seen": despiked, "despiked_seen_at": NOW - pruner.IDLE_S - 1}
    status, result, calls = _run(monkeypatch, despiked, state)
    assert status == "done" and result == {"kept": 9}
    assert calls == [("traccar", 54, FROM - HOLD, TO)]  # hi == TO (below the cap)


def test_reprune_clamps_to_the_despiked_frontier(monkeypatch):
    # a recent burst whose top pokes past the clean edge: despiked between from and to, idle
    # escape fired => ceiling == despiked, so hi clamps to despiked (never prune past clean)
    despiked = FROM + 3600
    state = {"despiked_seen": despiked, "despiked_seen_at": NOW - pruner.IDLE_S - 1}
    _status, _result, calls = _run(monkeypatch, despiked, state)
    assert calls == [("traccar", 54, FROM - HOLD, despiked)]


def test_reprune_holds_back_horizon_while_despiked_advances(monkeypatch):
    # despiked still advancing (fresh seen) => ceiling == despiked - HORIZON_S, the data
    # holdback binds and caps hi there rather than at despiked itself
    despiked = FROM + 3600
    status, result, calls = _run(monkeypatch, despiked, state={})  # empty => seen=now, holdback
    assert calls == [("traccar", 54, FROM - HOLD, despiked - HOLD)]


def test_reprune_span_entirely_above_cap_is_a_noop(monkeypatch):
    # despiked below from-HORIZON: nothing to archive in-span => no prune_band, kept 0
    despiked = FROM - 10_000
    state = {"despiked_seen": despiked, "despiked_seen_at": NOW - pruner.IDLE_S - 1}
    status, result, calls = _run(monkeypatch, despiked, state)
    assert (status, result) == ("done", {"kept": 0})
    assert calls == []


def test_reprune_no_despiked_yet_is_a_noop(monkeypatch):
    status, result, calls = _run(monkeypatch, despiked=None, state={})
    assert (status, result) == ("done", {"kept": 0})
    assert calls == []
