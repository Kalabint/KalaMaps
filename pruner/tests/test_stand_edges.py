"""The edges of a stand (RobustConfig.stand_kmh): a fix under 1 km/h beside one at or over it.

A car at a light does not move, so distance alone keeps none of its standing fixes and a
playback glides through the stop. The machine keeps the first and the last: while MOVING
at once, while STOPPED once a start is confirmed. Parked noise adds no rows, and pruning in
bands gives the rows of one batch run.
"""

import os
import random
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pruner_core import Point, RobustConfig, prune  # noqa: E402
from test_context_cap import T0, TIERS, Db, _replay  # noqa: E402

import pruner  # noqa: E402

M = 1 / 111_195.0  # degrees of latitude per metre
OFF = RobustConfig(stand_kmh=0.0)


def _trace(*segments, dt=1.0):
    """segments: (speed in km/h, seconds), heading north; a standing fix does not move."""
    out, t, north = [], T0, 0.0
    for kmh, secs in segments:
        for _ in range(round(secs / dt)):
            t += dt
            north += kmh / 3.6 * dt
            out.append(Point(len(out) + 1, t, 8.0, 47.0 + north * M, float(kmh)))
    return out


def _standing(points):
    """(first, last) id of each run of fixes under 1 km/h."""
    runs = []
    for p in points:
        if p.speed >= 1:
            continue
        if runs and runs[-1][1] == p.id - 1:
            runs[-1][1] = p.id
        else:
            runs.append([p.id, p.id])
    return runs


def _ids(points, cfg=None):
    kept = prune(points, cfg or RobustConfig())
    ids = [k.p.id for k in kept]
    times = [k.p.t for k in kept]
    assert len(ids) == len(set(ids)) and times == sorted(times)
    assert sum(k.represented + 1 for k in kept) == ids[-1]
    return ids


def _within(ids, run):
    return [i for i in ids if run[0] <= i <= run[1]]


def test_a_light_of_10_s_keeps_its_first_and_last_standing_fix():
    trace = _trace((50, 120), (0, 10), (50, 120))
    (run,) = _standing(trace)
    assert _within(_ids(trace), run) == run
    assert _within(_ids(trace, OFF), run) == []


def test_a_light_of_90_s_adds_nothing_but_the_settle_fix_between_its_ends():
    trace = _trace((50, 120), (0, 90), (50, 120))
    (run,) = _standing(trace)
    first, last = run
    # settle_sec into the stand the machine flips to STOPPED and keeps that fix
    settled = _within(_ids(trace, OFF), run)
    assert len(settled) == 1 and first < settled[0] < last
    assert _within(_ids(trace), run) == [first, *settled, last]


@pytest.mark.parametrize("seconds", [1, 3])
def test_a_stop_of_a_few_zero_fixes(seconds):
    trace = _trace((50, 120), (0, seconds), (50, 120))
    (run,) = _standing(trace)
    assert _within(_ids(trace), run) == sorted(set(run))


def test_flicker_keeps_every_standing_fix_beside_a_moving_one():
    trace = _trace((50, 120), *[(0, 1), (3, 1)] * 10, (50, 60))
    runs = _standing(trace)
    assert len(runs) == 10
    ids = set(_ids(trace))
    assert all(first in ids for first, _ in runs)


def _noise(start, n, seconds_apart=1.0, seed=5):
    """A parked receiver after `start`: within 2 m of the place, speeds 0 to 2 km/h."""
    rnd = random.Random(seed)
    return [
        Point(
            start.id + i,
            start.t + i * seconds_apart,
            start.lon,
            start.lat + rnd.uniform(-2, 2) * M,
            rnd.uniform(0, 2),
        )
        for i in range(1, n + 1)
    ]


def test_parked_noise_adds_no_rows():
    parked = [Point(1, T0, 8.0, 47.0, 0.0)]
    parked += _noise(parked[0], 4 * 3600)
    assert len(_standing(parked)) > 1000  # the trace is full of edges
    assert prune(parked, RobustConfig()) == prune(parked, OFF)
    assert len(_ids(parked)) < 6


def test_a_start_after_parking_keeps_the_last_standing_fix():
    trace = _trace((0, 2 * 3600), (50, 120))
    last = _standing(trace)[0][1]
    ids = _ids(trace)
    assert last in ids and last not in _ids(trace, OFF)
    assert [i for i in ids if 1 < i < last] == [i for i in _ids(trace, OFF) if 1 < i < last]


def test_the_following_fix_counts_only_within_a_bands_reach():
    cfg = RobustConfig()
    assert cfg.stand_next_s <= pruner.HORIZON_S
    trace = _trace((50, 120), (0, 10), (50, 60))
    last = _standing(trace)[0][1]
    for silence, kept in ((cfg.stand_next_s - 1, True), (cfg.stand_next_s, False)):
        late = trace[:last] + [p._replace(t=p.t + silence) for p in trace[last:]]
        assert (last in _ids(late)) is kept


# ── bands against one batch run ──────────────────────────────────────────────


def _rows(trace):
    """_fetch_rows tuples: (id, epoch, lon, lat, fixtime, speed_knots, course, alt, acc, attrs)."""
    return [
        (p.id, p.t, p.lon, p.lat, pruner._ts(p.t), p.speed / 1.852, 0.0, 500.0, 5.0, "{}")
        for p in trace
    ]


def _with_stands():
    """A start out of parking, lights of 1, 10, 90 and 200 s, parking again."""
    return _trace(
        (0, 900),
        (50, 400),
        (0, 1),
        (50, 400),
        (0, 10),
        (50, 400),
        (0, 90),
        (50, 400),
        (0, 200),
        (50, 400),
        (0, 900),
    )


def _borders(trace):
    """Band ends around both edges of every stand."""
    return [
        trace[i - 1].t + off
        for run in _standing(trace)
        for i in run
        for off in (-30, -1, 0, 0.5, 1, 5, 30)
        if trace[0].t < trace[i - 1].t + off < trace[-1].t
    ]


def _batch(rows):
    return [k.p.id for k in prune([pruner._point(r) for r in rows], RobustConfig())]


def test_a_band_border_beside_an_edge_gives_the_batch_rows(monkeypatch):
    trace = _with_stands()
    rows = _rows(trace)
    want = _batch(rows)
    edges = {i for run in _standing(trace)[1:-1] for i in run}
    assert edges <= set(want)
    for border in _borders(trace):
        db = Db(monkeypatch, rows, 10**9)
        pruner.prune_band(db, "s", 1, None, border, TIERS)
        bead = db.last_before(db, "s", 1, border)
        pruner.prune_band(db, "s", 1, border, trace[-1].t + 1, TIERS, after=bead)
        assert sorted(db.arch) == want, border - T0


@pytest.mark.parametrize("tick", [7.0, 60.0, 293.0])
def test_the_live_front_gives_the_batch_rows(monkeypatch, tick):
    rows = _rows(_with_stands())
    db = Db(monkeypatch, rows, 10**9)
    _replay(monkeypatch, db, tick)
    assert sorted(db.arch) == _batch(rows)


@pytest.mark.parametrize("into", [5, 100, 195])
def test_a_context_that_starts_inside_a_stand_keeps_its_last_fix(monkeypatch, into):
    trace = _with_stands()
    first, last = _standing(trace)[4]  # the 200 s light
    rows, context = _rows(trace), trace[first - 1].t + into
    start = min(context + 60, trace[last - 1].t)
    db = Db(monkeypatch, rows, 10**9, lookback=start - context)
    pruner.prune_band(db, "s", 1, start, trace[-1].t + 1, TIERS)
    assert db.fetched[0][1] == first - 1 + into
    assert sorted(db.arch) == [i for i in _batch(rows) if trace[i - 1].t >= start]
    assert last in db.arch


def test_a_silence_after_a_stand_gives_the_batch_rows(monkeypatch):
    # the fix that would make the edge comes later than a band reads past its end
    trace = _with_stands()
    last = _standing(trace)[2][1]
    trace = trace[:last] + [p._replace(t=p.t + 600) for p in trace[last:]]
    rows, stood = _rows(trace), trace[last - 1].t
    for border in (stood + 1, stood + 100, stood + 299):
        db = Db(monkeypatch, rows, 10**9)
        # newest first, as a history load: no run re-decides a fix before the border
        pruner.prune_band(db, "s", 1, border, trace[-1].t + 1, TIERS)
        pruner.prune_band(db, "s", 1, None, border, TIERS)
        assert sorted(db.arch) == _batch(rows), border - stood
