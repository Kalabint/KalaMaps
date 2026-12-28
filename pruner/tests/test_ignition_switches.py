"""The ignition rule (RobustConfig.ignition_hold_s): the first fix after each change that
holds is kept, beside the machine and outside the distance chain.
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pruner_core import SWITCH, RobustConfig, assign_levels, prune  # noqa: E402
from test_context_cap import T0, Db, _assert_balanced, _replay  # noqa: E402
from test_pruner_core import TIERS  # noqa: E402
from test_stand_edges import _rows, _trace  # noqa: E402

import pruner  # noqa: E402

OFF = RobustConfig(ignition_hold_s=0.0)


def _ign(points, *stretches):
    """stretches: (ignition, seconds) from the trace's start; the last state goes on."""
    out = []
    for p in points:
        into, state = p.t - T0 - 1, stretches[-1][0]
        for value, seconds in stretches:
            if into < seconds:
                state = value
                break
            into -= seconds
        out.append(p._replace(ign=state))
    return out


def _added(points):
    """Ids the rule adds. The machine's rows are all still there, as they were."""
    plain = {k.p.id: k.kind for k in prune(points, OFF)}
    kept = prune(points, RobustConfig())
    assert {k.p.id: k.kind for k in kept if k.kind != SWITCH} == plain
    assert sum(k.represented + 1 for k in kept) == kept[-1].p.id - points[0].id + 1
    return [k.p.id for k in kept if k.kind == SWITCH]


def _parked():
    return _trace((0, 1200))


def test_off_and_on_of_a_short_stop_are_kept():
    points = _ign(_parked(), (True, 300), (False, 200), (True, 0))
    assert _added(points) == [301, 501]


@pytest.mark.parametrize("seconds,want", [(59, []), (60, [301, 361])])
def test_a_change_must_hold(seconds, want):
    points = _ign(_parked(), (True, 300), (False, seconds), (True, 0))
    assert _added(points) == want


def test_a_flickering_line_adds_nothing_but_the_change_that_lasts():
    flicker = [(False, 5), (True, 5)] * 20
    assert _added(_ign(_parked(), (True, 300), *flicker, (True, 0))) == []
    assert _added(_ign(_parked(), (True, 300), *flicker, (False, 0))) == [501]


def test_a_fix_without_ignition_says_nothing():
    points = _ign(_parked(), (True, 300), (False, 30), (None, 100), (True, 0))
    assert _added(points) == [301, 431]
    assert _added(_parked()) == []


def test_levels_of_the_other_rows_stay_and_a_switch_gets_the_finest():
    trace = _trace((50, 600), (0, 200), (50, 600))
    points = _ign(trace, (True, 610), (False, 180), (True, 0))
    plain = assign_levels(prune(points, OFF), TIERS)
    kept = prune(points, RobustConfig())
    levels = assign_levels(kept, TIERS)
    switches = [k.p.id for k in kept if k.kind == SWITCH]
    assert switches
    assert {levels[i] for i in switches} == {(3, None)}
    assert {i: v for i, v in levels.items() if i not in switches} == plain


def test_the_state_before_a_long_silence_does_not_count():
    # a band's context need not reach back over it, so a batch run must not either
    trace = _trace((0, 100), (0, 300))
    trace = [p if p.id <= 100 else p._replace(t=p.t + 8 * 3600) for p in trace]
    points = [p._replace(ign=p.id > 100 and not 150 < p.id <= 152) for p in trace]
    assert _added(points) == _added(points[100:]) == []


def test_the_stored_text_gives_the_ignition():
    row = (1, T0, 8.0, 47.0, None, 0.0, 0.0, 500.0, 5.0)
    for text, want in (
        ('{"ignition":true,"io239":1}', True),
        ('{"sat":9,"ignition": false}', False),
        ('{"note":"\\"ignition\\":true"}', None),
        ('{"motion":false}', None),
        (None, None),
    ):
        assert pruner._point(row + (text,)).ign is want


@pytest.mark.parametrize("tick", [7.0, 60.0, 293.0])
def test_the_live_front_gives_the_batch_rows(monkeypatch, tick):
    hold = RobustConfig().ignition_hold_s
    assert hold <= pruner.HORIZON_S
    trace = _trace((0, 900), (50, 400), (0, 200), (50, 400), (0, 900))
    states = [(False, 900), (True, 450), (False, 90), (True, 5), (False, 30), (True, 0)]
    points = _ign(trace, *states)
    rows = [
        r[:9] + ('{"ignition":%s}' % ("true" if p.ign else "false"),)
        for r, p in zip(_rows(trace), points)
    ]
    db = Db(monkeypatch, rows, 10**9)
    _replay(monkeypatch, db, tick)
    want = [k.p.id for k in prune([pruner._point(r) for r in rows], RobustConfig())]
    assert sorted(db.arch) == want
    _assert_balanced(db)  # what the archive check (_GAPS_SQL) holds each claim against
