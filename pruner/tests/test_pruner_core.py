"""Unit tests for the pruner core (pruner_core.py).

The algorithm itself is corpus-validated;
these tests pin its behavioural contract on synthetic
traces so a silent divergence or edit breaks loudly:

  - stationary dwell keeps nothing but the entry point + keepalive beads
  - a single-fix teleport (unconfirmed excursion) is never kept
  - sustained movement confirms, flushes the pending run, and decimates at D
  - arrival settles back to STOPPED and dwell noise stays suppressed
  - a park settles whatever the fix spacing; a device walking on does not settle
  - represented-count conservation: sum(represented+1) == input count
  - output ids are unique (bead-then-movement dedup) and position-preserving
  - assign_levels: nested distance chain is deterministic and monotone;
    time chain assigns beads only, movement points get t_log2 None

All traces are deterministic (fixed jitter cycle, no RNG).
"""

import math
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pruner_core import Kept, Point, RobustConfig, assign_levels, prune  # noqa: E402

LAT0, LON0 = 47.0, 8.0
M_PER_DEG_LAT = 111194.93  # 2*pi*R/360, R = 6371008.8 (matches pruner_core._R)

# same 13-tier ladder as km_tiers seed / pruner/_smoketest.py
# Keyed by log2(distance_m): 15 = 32768 m coarsest .. 3 = 8 m finest.
TIERS = [
    {"log2_m": 15, "distance_m": 32768, "time_min": 8192},
    {"log2_m": 14, "distance_m": 16384, "time_min": 4096},
    {"log2_m": 13, "distance_m": 8192, "time_min": 2048},
    {"log2_m": 12, "distance_m": 4096, "time_min": 1024},
    {"log2_m": 11, "distance_m": 2048, "time_min": 512},
    {"log2_m": 10, "distance_m": 1024, "time_min": 512},
    {"log2_m": 9, "distance_m": 512, "time_min": 256},
    {"log2_m": 8, "distance_m": 256, "time_min": 128},
    {"log2_m": 7, "distance_m": 128, "time_min": 64},
    {"log2_m": 6, "distance_m": 64, "time_min": 64},
    {"log2_m": 5, "distance_m": 32, "time_min": 64},
    {"log2_m": 4, "distance_m": 16, "time_min": 64},
    {"log2_m": 3, "distance_m": 8, "time_min": 64},
]

# deterministic sub-scatter jitter (metres north/east), cycled
JITTER = [(0.0, 0.0), (2.0, -1.0), (-2.0, 1.0), (1.0, 2.0), (-1.0, -2.0)]
TIER_KEYS = sorted((t["log2_m"] for t in TIERS), reverse=True)


def _at(north_m: float, east_m: float) -> tuple[float, float]:
    """(lat, lon) at a metre offset from the anchor."""
    lat = LAT0 + north_m / M_PER_DEG_LAT
    lon = LON0 + east_m / (M_PER_DEG_LAT * math.cos(math.radians(LAT0)))
    return lat, lon


class Trace:
    """Synthetic trace builder: monotone ids and fixtimes, metre-space moves."""

    def __init__(self, t0: float = 1_000_000.0):
        self.points: list[Point] = []
        self.t = t0
        self.next_id = 1
        self.north = 0.0
        self.east = 0.0

    def stationary(self, n: int, dt: float = 10.0, speed: float = 0.0):
        for i in range(n):
            jn, je = JITTER[i % len(JITTER)]
            lat, lon = _at(self.north + jn, self.east + je)
            self.points.append(Point(self.next_id, self.t, lon, lat, speed))
            self.next_id += 1
            self.t += dt
        return self

    def drive_east(self, n: int, step_m: float = 100.0, dt: float = 10.0, speed: float = 36.0):
        for _ in range(n):
            self.east += step_m
            lat, lon = _at(self.north, self.east)
            self.points.append(Point(self.next_id, self.t, lon, lat, speed))
            self.next_id += 1
            self.t += dt
        return self

    def teleport(self, north_m: float, east_m: float, speed: float = 0.0, dt: float = 10.0):
        """One displaced fix; the trace position itself does not move."""
        lat, lon = _at(self.north + north_m, self.east + east_m)
        self.points.append(Point(self.next_id, self.t, lon, lat, speed))
        self.next_id += 1
        self.t += dt
        return self


def _ids(kept: list[Kept]) -> list[int]:
    return [k.p.id for k in kept]


def _assert_core_invariants(points: list[Point], kept: list[Kept]):
    """Invariants that must hold for ANY input: unique ids, position-preserving
    (only original fixes emitted), fixtime order."""
    ids = _ids(kept)
    assert len(ids) == len(set(ids)), "duplicate ids in output (dedup broken)"
    by_id = {p.id: p for p in points}
    for k in kept:
        assert by_id[k.p.id] == k.p, "output fix differs from the input fix"
    times = [k.p.t for k in kept]
    assert times == sorted(times), "output not in fixtime order"


def test_stationary_dwell_keeps_entry_plus_keepalive_beads():
    # 2h of 60s fixes at one spot: keepalive_sec=3840 -> exactly one bead fires.
    tr = Trace().stationary(120, dt=60.0)
    cfg = RobustConfig()
    kept = prune(tr.points, cfg)
    _assert_core_invariants(tr.points, kept)

    assert kept[0].p.id == tr.points[0].id and kept[0].kind == 0
    beads = [k for k in kept[1:] if k.kind == 1]
    movement = [k for k in kept[1:] if k.kind == 0]
    assert movement == [], "stationary jitter produced movement points"
    assert len(beads) == 1
    # the bead fires at the first fix past the keepalive gap from the entry
    assert beads[0].p.t - tr.points[0].t > cfg.keepalive_sec


def test_single_fix_teleport_is_not_kept():
    # 10 min dwell, one 500m excursion fix, 10 min dwell: the excursion is
    # active (d >> bar) but never confirms (one fix, then calm clears pending).
    tr = Trace().stationary(60)
    spike_id = tr.next_id
    tr.teleport(0.0, 500.0).stationary(60)
    kept = prune(tr.points, RobustConfig())
    _assert_core_invariants(tr.points, kept)
    assert spike_id not in _ids(kept)
    assert all(k.kind == 0 for k in kept[:1]) and len(kept) == 1


def test_noisy_speed_excursion_does_not_confirm():
    # a persistent >bar excursion (multipath dwell 60m out) with one noisy
    # speed fix must NOT confirm UNDER REFERENCE SEMANTICS (exit_budget_m=inf): the
    # confirm gate is then the pending run's MEDIAN speed (sustained_speed),
    # not any single fix over the gate. The finite default DELIBERATELY
    # diverges: a sustained offset that never returns inside the bar exhausts
    # the displacement reserve and confirms — it is indistinguishable from a
    # real 60 m reposition, and suppressing it is what hid sub-gate hiking
    # (a slow climb on foot; see test_slow_movement). A RETURNING excursion still
    # never confirms — that contract lives in test_returning_jitter_never_exits.
    tr = Trace().stationary(60)
    tr.east += 60.0  # jump the anchor: subsequent fixes cluster 60m out
    tr.stationary(2, dt=30.0)
    tr.stationary(1, dt=30.0, speed=10.0)  # the one noisy speed report
    tr.stationary(9, dt=30.0)
    kept = prune(tr.points, RobustConfig(exit_budget_m=math.inf))
    _assert_core_invariants(tr.points, kept)
    assert len(kept) == 1 and kept[0].p.id == tr.points[0].id


def test_bead_that_confirms_movement_dedups_to_one_movement_row():
    # sparse dwell then a drive timed so the keepalive gap (3840s) elapses
    # mid-burst: the same fix is emitted as a bead AND re-emitted by the
    # confirm flush. km_pruned is PK'd on (deviceid, id) — the output must
    # carry that id once, as movement (kind 0).
    tr = Trace().stationary(6, dt=600.0)  # fixes to t0+3000, next at t0+3600
    tr.drive_east(40)  # t0+3600 .. t0+3990; bead gap crossed at t0+3850
    kept = prune(tr.points, RobustConfig())
    _assert_core_invariants(tr.points, kept)  # unique ids is the core assert

    bead_fix = next(p for p in tr.points if p.t == 1_000_000.0 + 3850.0)
    occurrences = [k for k in kept if k.p.id == bead_fix.id]
    assert len(occurrences) == 1 and occurrences[0].kind == 0


def test_sustained_movement_confirms_and_keeps_the_drive():
    # 10 min dwell then a 36 km/h drive (100 m / 10 s): persist_sec=300 of
    # sustained displacement + median speed over the gate confirms MOVING and
    # flushes the pending run. Every drive fix is > decimate_m apart -> kept.
    tr = Trace().stationary(60)
    first_drive_id = tr.next_id
    tr.drive_east(40)
    kept = prune(tr.points, RobustConfig())
    _assert_core_invariants(tr.points, kept)

    drive_keeps = [k for k in kept if k.p.id >= first_drive_id]
    dwell_keeps = [k for k in kept if 1 < k.p.id < first_drive_id]
    # only the last standing fix, the edge of the stand (test_stand_edges.py)
    assert _ids(dwell_keeps) == [first_drive_id - 1], "pre-drive dwell noise leaked into the output"
    assert len(drive_keeps) == 40, "confirmed drive fixes 100m apart must all be kept"
    assert all(k.kind == 0 for k in drive_keeps)


def test_moving_decimates_below_decimate_m():
    # once MOVING, fixes < decimate_m (8m) from the last keep are dropped:
    # drive to confirm, then creep east 2m per fix — the creep run collapses
    # onto ~1 keep per 8m of accumulated displacement, not 1 per fix.
    tr = Trace().stationary(60).drive_east(40)
    first_creep_id = tr.next_id
    tr.drive_east(40, step_m=2.0, speed=36.0)  # keeps MOVING (speed high, no settle)
    kept = prune(tr.points, RobustConfig())
    _assert_core_invariants(tr.points, kept)

    creep_keeps = [k for k in kept if k.p.id >= first_creep_id]
    # 40 fixes * 2m = 80m of travel at 8m decimation -> ~10 keeps, never 40
    assert 5 <= len(creep_keeps) <= 15


def test_arrival_settles_and_dwell_stays_suppressed():
    # drive, then dwell: within settle_sec (60s) the machine flips to STOPPED
    # (emitting the settle fix) and the remaining dwell adds nothing.
    tr = Trace().stationary(60).drive_east(40)
    arrival_t = tr.t
    tr.stationary(60)  # 600s of dwell
    kept = prune(tr.points, RobustConfig())
    _assert_core_invariants(tr.points, kept)

    cfg = RobustConfig()
    late = [k for k in kept if k.p.t > arrival_t + cfg.settle_sec + 10.0]
    assert late == [], "dwell noise after settle leaked into the output"


@pytest.mark.parametrize("dt", [1.0, 45.0, 61.0, 90.0, 3600.0, 1.3])
def test_parked_after_a_drive_settles_whatever_the_spacing(dt):
    # MOVING returns to STOPPED only through the settle test and keeps no beads, so a park
    # that never settles keeps nothing for as long as it lasts. The test asks for settle_sec
    # of history inside the radius; it used to ask for a fix exactly settle_sec back, so of
    # these spacings only the integer 1 s one settled (a parked tracker with hourly fixes).
    cfg = RobustConfig()
    tr = Trace().stationary(60).drive_east(40)
    park_start = tr.t
    tr.stationary(int(4 * 3600 / dt) + 1, dt=dt)
    kept = prune(tr.points, cfg)
    _assert_core_invariants(tr.points, kept)

    parked = [k for k in kept if k.p.t >= park_start]
    beads = [k for k in parked if k.kind == 1]
    assert beads, "the park never settled: no keepalive bead"
    # the first standing fix (the edge of the stand) and the settle fix, then STOPPED: the
    # rest is beads, at most one per keepalive gap
    assert parked[0].p.t == park_start
    assert all(k.kind == 1 for k in parked[2:])
    assert len(beads) <= 4 * 3600 / cfg.keepalive_sec


@pytest.mark.parametrize("dt", [45.0, 61.0, 90.0, 3600.0, 1.3])
def test_a_moving_device_does_not_settle(dt):
    # Walking pace (5 km/h) after a drive, whatever the spacing: the fixes spread over far
    # more than the radius in any settle_sec, so the machine stays MOVING. A false settle is
    # made visible by pinning the reference exit (infinite budget) and a device reporting no
    # speed: back in STOPPED nothing could confirm an exit again, and the walk would stop
    # being kept.
    cfg = RobustConfig(exit_budget_m=math.inf)
    tr = Trace().stationary(60).drive_east(40)
    first_walk_id = tr.next_id
    step = 5 / 3.6 * dt
    tr.drive_east(int(2 * 3600 / dt) + 2, step_m=step, dt=dt, speed=0.0)
    kept = prune(tr.points, cfg)
    _assert_core_invariants(tr.points, kept)

    walk = [k for k in kept if k.p.id >= first_walk_id]
    assert all(k.kind == 0 for k in walk)
    n = len(tr.points) - first_walk_id + 1
    # every fix past decimate_m from the last keep is kept: all of them, or every
    # ceil(decimate_m / step)-th one on dense spacing
    assert len(walk) >= n // math.ceil(cfg.decimate_m / step) - 1
    assert walk[-1].p.t >= tr.points[-1].t - (math.ceil(cfg.decimate_m / step) + 1) * dt


def test_represented_conservation():
    # sum(represented+1) over the kept rows == input count up to the last keep;
    # this trace ends on a kept drive fix, so it covers the whole input. This is
    # the km_pruned completeness contract (consumers reconstruct source density).
    tr = Trace().stationary(60).drive_east(40)
    kept = prune(tr.points, RobustConfig())
    assert kept[-1].p.id == tr.points[-1].id  # precondition: ends on a keep
    assert sum(k.represented + 1 for k in kept) == len(tr.points)


def test_assign_levels_distance_chain_monotone_and_deterministic():
    # straight 30km line, 10m spacing: cumulative survivor counts must shrink
    # towards the coarse end, every point gets a d_log2, movement t_log2=None.
    tr = Trace().drive_east(3000, step_m=10.0, dt=1.0, speed=36.0)
    kept = [Kept(p, 0) for p in tr.points]

    levels = assign_levels(kept, TIERS)
    assert set(levels.keys()) == {p.id for p in tr.points}
    assert all(3 <= d <= 15 and t is None for d, t in levels.values())

    # walk coarse -> fine; the set a zoom shows is {d_log2 >= L}
    cumulative = [sum(1 for d, _ in levels.values() if d >= k) for k in TIER_KEYS]
    assert cumulative == sorted(cumulative), "coarser tier kept more points than a finer one"
    assert cumulative[-1] == len(tr.points)  # finest tier covers every kept point
    # 30km at D=32768 leaves a handful of coarse anchors, not everything
    assert 1 <= cumulative[0] <= 20

    # seeded dither: same input -> same assignment
    assert assign_levels(kept, TIERS) == levels


def test_assign_levels_time_chain_assigns_beads_only():
    # dwell beads at exactly the finest cadence (64 min): all get a t_log2,
    # the first bead anchors every chain (coarsest tier), and each coarser tier
    # keeps a subset of the one below.
    tr = Trace()
    beads = []
    for i in range(49):
        tr.stationary(1, dt=64 * 60.0)
        beads.append(Kept(tr.points[-1], 1))
    movement = Kept(Point(9999, tr.t + 10.0, LON0, LAT0 + 0.01, 36.0), 0)
    levels = assign_levels(beads + [movement], TIERS)

    assert levels[9999][1] is None  # movement point: no t_log2
    bead_t = {k.p.id: levels[k.p.id][1] for k in beads}
    assert all(t is not None for t in bead_t.values())
    assert bead_t[beads[0].p.id] == TIER_KEYS[0]  # first bead survives to the coarsest cadence

    counts = [sum(1 for t in bead_t.values() if t >= k) for k in TIER_KEYS]
    assert counts == sorted(counts)
    assert counts[-1] == 49
    # 8192-min coarsest cadence over 49 beads at 64-min spacing -> ~ every 128th
    assert counts[0] <= 3


def test_input_truncated_mid_onset_drops_the_pending_run():
    """Documents WHY the pruner's commit ceiling must hold back HORIZON_S of
    data (pruner.process_device_incremental): a window that ENDS mid
    motion-onset cannot confirm the onset (persist_sec unreached, exit budget
    infinite), so the whole pending acceleration is silently dropped — the
    stub (101 clean fixes -> 2 kept). The same trace
    with context past the onset keeps the run."""

    def trace():
        return Trace().stationary(120).drive_east(11, step_m=100.0, dt=10.0)

    # full context: onset confirms (110 s of pending + persist via later fixes)
    full = trace().drive_east(30, step_m=100.0, dt=10.0)
    kept_full = prune(full.points, RobustConfig())
    drive_ids = {p.id for p in full.points[120:131]}
    assert len(drive_ids & {k.p.id for k in kept_full}) >= 8

    # truncated at the live edge mid-onset: the pending run is dropped entirely.
    # Pinned under reference semantics (inf budget) — the docstring's premise. The
    # finite default confirms a fast onset via the displacement reserve within
    # ~2 fixes, shrinking (not eliminating) the stub class the commit-ceiling
    # holdback protects against; the holdback stays load-bearing either way.
    cut = trace()
    kept_cut = prune(cut.points, RobustConfig(exit_budget_m=math.inf))
    assert len(drive_ids & {k.p.id for k in kept_cut}) == 0
    _assert_core_invariants(cut.points, kept_cut)
