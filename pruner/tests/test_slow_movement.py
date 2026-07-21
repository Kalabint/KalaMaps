"""Sustained slow movement must exit the dwell; returning jitter must not.

A slow climb on foot, at about 1 km/h, sits under speed_gate_kmh. With
exit_budget_m = inf the speed median is the ONLY dwell exit, so the machine
re-anchors on the walker's drifting window median every persist_sec and emits
nothing but the keepalive bead: the map bridges the climb as a straight line.

The discriminator (user-stated): JITTER COMES BACK, sustained movement does
not. The exit budget encodes it: a fix back inside the frozen bar refills the
reserve instantly (calm_sec 0), so only drift that never returns can exhaust it,
and an exhausted reserve counts as movement whatever the speed median says.
These tests pin that from both sides:

  - an invented slow climb (fixtures/slow_climb.csv: 725 fixes, 68 min, 796 m
    net, median 1.0 km/h, with rests) emits interior geometry with the finite
    default and is a void of over 700 m with exit_budget_m = inf
  - a synthetic sub-gate drift exits the dwell and bounds the kept-track gap
  - synthetic parked scatter, including excursions that RETURN, never exits

Deterministic throughout (fixed data and jitter cycle, no RNG), like test_pruner_core.
"""

import csv
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pruner_core import Point, RobustConfig, haversine, prune  # noqa: E402

LAT0, LON0 = 35.0, -40.0  # invented, in the open sea
M_PER_DEG_LAT = 111194.93
M_PER_DEG_LON = M_PER_DEG_LAT * math.cos(math.radians(LAT0))

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "slow_climb.csv")


def _pt(i, t, x_m, y_m, speed_kmh):
    return Point(i, t, LON0 + x_m / M_PER_DEG_LON, LAT0 + y_m / M_PER_DEG_LAT, speed_kmh)


def slow_climb():
    with open(FIXTURE) as f:
        return [
            Point(
                int(r["id"]), float(r["t"]), float(r["lon"]), float(r["lat"]), float(r["speed_kmh"])
            )
            for r in csv.DictReader(f)
        ]


def _movement_keeps(kept):
    """Interior movement points: kind 0, excluding the unconditional entry keep."""
    return [k for k in kept[1:] if k.kind == 0]


def _max_keep_gap_m(kept):
    return max(haversine(a.p, b.p) for a, b in zip(kept, kept[1:]))


# ── the slow-climb trace ─────────────────────────────────────────────────────


def test_slow_climb_emits_interior_geometry():
    kept = prune(slow_climb(), RobustConfig())
    moves = _movement_keeps(kept)
    # 796 m of climb: the track must be walkable again, with many interior
    # keeps and no residual jump anywhere near the void below.
    assert len(moves) >= 8
    assert _max_keep_gap_m(kept) < 150


def test_slow_climb_with_inf_budget_reproduces_the_void():
    # with an inf budget only the speed median can exit, and the climb stays under
    # the gate throughout: up to the keepalive bead after 64 min nothing is kept,
    # and the map bridges that as a straight line. (This rendering is pinned.)
    kept = prune(slow_climb(), RobustConfig(exit_budget_m=math.inf))
    assert _max_keep_gap_m(kept) > 500


# ── synthetic: sustained sub-gate drift exits ─────────────────────────────────


def test_sustained_slow_drift_exits_the_dwell():
    # 1.0 km/h straight-line drift, fix every 5 s (1.39 m/fix), deterministic
    # +/-5 m cross-track jitter cycle, 30 min = 500 m. Speed stays under the
    # 2.778 gate the whole time: only the displacement reserve can exit.
    jitter = [5.0, -3.0, 2.0, -5.0, 4.0, -2.0]
    trace = [_pt(i, i * 5.0, i * 1.389, jitter[i % 6], 1.0) for i in range(360)]
    kept = prune(trace, RobustConfig())
    assert len(_movement_keeps(kept)) >= 4
    assert _max_keep_gap_m(kept) < 150


# ── synthetic: parked jitter, excursions that come back ───────────────────────


def test_returning_jitter_never_exits():
    # Parked for 50 min at 10 s cadence: +/-6 m scatter cycle, and every ~5 min
    # a 3-fix one-sided excursion to ~45 m that RETURNS to the anchor. Returning
    # inside the frozen bar refills the reserve (calm_sec 0), so no excursion
    # chain may confirm movement: everything after the entry keep must be beads.
    jitter = [6.0, -4.0, 3.0, -6.0, 5.0, -3.0]
    trace = []
    for i in range(300):
        if i % 30 in (10, 11, 12):  # the excursion: out, hold, and back next fix
            trace.append(_pt(i, i * 10.0, 45.0, jitter[i % 6], 0.4))
        else:
            trace.append(_pt(i, i * 10.0, jitter[i % 6], -jitter[(i + 2) % 6], 0.4))
    kept = prune(trace, RobustConfig())
    assert _movement_keeps(kept) == []
