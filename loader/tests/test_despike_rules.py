"""What the jump filter keeps and drops, rule by rule, and the quick dwell window.

Invented coordinates: metres north and east of a stay, the device at 1 fix per
10 s unless a test says otherwise.
"""

import math
import os
import random
import sys
from statistics import median

LOADER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if LOADER_DIR not in sys.path:
    sys.path.insert(0, LOADER_DIR)

from despike import DespikeConfig, DPoint, _m, _Window, despike  # noqa: E402

LAT, LON = 10.0, 20.0
DEG_PER_M = 1 / 111_195.0


class Track:
    def __init__(self):
        self.pts, self.t = [], 0.0

    def fix(self, dt, north, east=0.0, kmh=0.0, acc=5.0):
        self.t += dt
        lat = LAT + north * DEG_PER_M
        lon = LON + east * DEG_PER_M / math.cos(math.radians(LAT))
        self.pts.append(DPoint(len(self.pts) + 1, self.t, lon, lat, kmh, acc))
        return self

    def stay(self, seconds, north=0.0, east=0.0):
        """Still, never twice on the very same spot."""
        for i in range(int(seconds / 10)):
            self.fix(10, north + i % 3, east + i % 2)
        return self

    def go(self, start, end, kmh, dt=10, acc=5.0):
        """North or south at a steady speed the device reports."""
        step = kmh / 3.6 * dt
        n = max(1, round(abs(end - start) / step))
        for i in range(1, n + 1):
            self.fix(dt, start + (end - start) * i / n, kmh=kmh, acc=acc)
        return self


def _dropped(track):
    return [(p.id, why) for p, why in sorted(despike(track.pts).rejects)]


def _reasons(track):
    return {why for _, why in _dropped(track)}


# ── slow excursions: what is a trip, what is drift ────────────────────────────


def test_short_drive_and_the_parking_after_it_is_kept():
    """Three minutes of driving, then parked: the median speed of the quarter hour is 0."""
    assert _dropped(Track().stay(900).go(0, 1500, 30).stay(2000, 1500)) == []


def test_drive_to_a_shop_and_back_is_kept():
    assert _dropped(Track().stay(900).go(0, 800, 40).stay(300, 800).go(800, 0, 40).stay(600)) == []


def test_slow_walk_is_kept_from_ten_minutes_on():
    """Most of the time is spent standing at the far end, so the median speed is 0."""

    def walk(rest):
        return Track().stay(900).go(0, 100, 5).stay(rest, 100).go(100, 0, 5).stay(600)

    assert _dropped(walk(600)) == []
    assert _reasons(walk(400)) == {"drift"}


def test_drift_the_own_speed_knows_nothing_of_is_dropped():
    """Out to 300 m in small steps at 0 km/h, for longer than an excursion is watched."""
    track = Track().stay(900)
    for i in range(1, 100):
        track.fix(10, 3 * i)
    dropped = _dropped(track.stay(600, 300))

    assert {why for _, why in dropped} == {"drift"}
    assert len(dropped) == 91  # the 900 s it was watched for


def test_move_seen_only_by_network_fixes_is_kept():
    """0 km/h on every fix, but it goes on and on without a jump: no drift gets that far."""
    track = Track().stay(900)
    for i in range(1, 31):
        track.fix(60, 100 * i)
    assert _dropped(track.stay(900, 3000)) == []


def test_teleport_that_stays_away_is_no_move():
    dropped = _dropped(Track().stay(900).stay(3000, 50_000))
    assert {why for _, why in dropped} == {"drift"}
    assert len(dropped) == 91  # what follows is a stay of its own


def test_drift_that_turns_back_is_no_move():
    """600 m out and most of the way back within the 900 s, at 0 km/h."""
    track = Track().stay(900)
    for i in range(1, 60):
        track.fix(10, 10 * i)
    for i in range(1, 40):
        track.fix(10, 590 - 12 * i)
    assert _reasons(track.stay(900, 122)) == {"drift"}


def test_slow_way_home_with_a_jump_in_it_is_drift():
    """Long enough and fast enough for a drive, but the place jumped on the way."""

    def out(jump):
        track = Track().stay(900).go(0, 300, 30)
        track.go(300 + jump, 500 + jump, 30).stay(400, 500 + jump)
        return track.go(500 + jump, 0, 30).stay(600)

    assert _dropped(out(0)) == []
    assert _reasons(out(1000)) == {"drift"}


def test_jump_in_a_walk_out_does_not_cost_the_walk():
    """The place froze while the phone was carried on, then it caught up at once. As the walk
    ends at the far place for good, only its own speed can tell."""

    def out(walked):
        track = Track().stay(900).go(0, walked, 4.5)
        for _ in range(100):
            track.fix(10, walked + 500)
        return track

    assert _dropped(out(300)) == []
    # all it walked is within drift's reach, the jump did the rest
    assert _reasons(out(100)) == {"drift"}


def test_jump_first_and_a_walk_after_it_is_kept():
    track = Track().stay(900).fix(1, 750, kmh=4.5).go(750, 1000, 4.5).stay(1500, 1000)
    assert _dropped(track) == []


def test_walk_that_has_turned_back_after_a_quarter_of_an_hour_is_kept():
    """Watched for 900 s it is still out, but nearer than it was."""
    track = Track().stay(900).go(0, 280, 4.5).stay(520, 280).go(280, 90, 4.5)
    assert _dropped(track.stay(900, 90)) == []


def test_silence_after_a_drive_does_not_cost_the_drive():
    """A short drive, then nothing for hours: the phone reports again a flight further on, or
    a slow bus ride."""
    for far in (600_000, 20_000):
        track = Track().stay(900).go(0, 300, 25).stay(600, 300)
        assert _dropped(track.fix(5400, far).stay(900, far)) == []


def test_place_after_a_silence_is_no_teleport():
    """The way was not seen: a phone that reports from 600 km further on after hours is there."""

    def away(silence):
        track = Track().stay(900).fix(silence, 600_000)
        for i in range(1, 100):
            track.fix(10, 600_000 + 5 * i)
        return track.stay(900, 600_500)

    assert _dropped(away(7200)) == []
    assert _reasons(away(10)) == {"drift"}


# ── the device's own speed against a poor accuracy ────────────────────────────


def test_ride_with_a_poor_accuracy_on_every_fix_is_kept():
    ride = Track().stay(900).go(0, 40_000, 100, acc=250).stay(900, 40_000)
    assert _dropped(ride) == []


def test_poor_fix_of_a_still_device_is_dropped():
    track = Track().stay(400).fix(10, 180, acc=250).fix(10, 90, acc=250).stay(400)
    assert _dropped(track) == [(41, "acc"), (42, "acc")]


def test_poor_chain_that_leads_back_to_the_stay_is_dropped():
    """A chain of a mast's places can agree with its own speed; it returns by a jump."""
    track = Track().stay(900).go(0, 3000, 120, acc=130).stay(600)
    assert _reasons(track) == {"acc"}
    assert len(_dropped(track)) == 9


# ── jumps ─────────────────────────────────────────────────────────────────────


def test_fix_aside_of_the_way_is_dropped_whatever_speed_it_claims():
    for kmh in (0, 40):
        track = Track().go(0, 1000, 36).fix(10, 1100, 2500, kmh=kmh).go(1200, 2200, 36)
        assert _dropped(track) == [(11, "jump")]


def test_progress_with_0_kmh_fixes_is_kept():
    """Network fixes of a ride say 0 km/h, but each lies further along the way."""
    track = Track().go(0, 2000, 100)
    for i in range(1, 6):
        track.fix(10, 2000 + 280 * i)
    track.go(3400, 6000, 100)
    assert _dropped(track) == []


def test_cached_place_sent_again_during_a_drive_is_dropped():
    track = Track().go(0, 5000, 50)
    away = [len(track.pts) + i for i in range(1, 5)]
    for i in range(4):
        track.fix(10, 700)
    track.go(5700, 9000, 50)
    assert _dropped(track) == [(i, "jump") for i in away]


def test_trip_that_starts_by_a_jump_is_dropped():
    track = Track().stay(900)
    for north in (150, 160, 175, 160):
        track.fix(3, north, kmh=8)
    track.go(160, 20, 12).stay(600)
    assert _reasons(track) == {"hop"}


def test_jump_far_out_does_not_cost_a_drive():
    """After a tunnel the receiver places the car 200 m further on within a second."""
    track = Track().stay(900).go(0, 2000, 40).fix(1, 2200, kmh=40)
    assert _dropped(track.go(2200, 0, 40).stay(600)) == []


def test_receiver_catching_up_by_a_few_metres_is_no_jump():
    track = Track().stay(900)
    track.go(0, 50, 20, dt=1).fix(1, 85, kmh=20).go(85, 400, 40, dt=1)
    assert _dropped(track.stay(30, 400).go(400, 0, 40, dt=1).stay(600)) == []


def test_speed_no_vehicle_leaves_a_stay_with_is_dropped():
    """0 to 190 km/h at once, and the own speed says so too."""
    track = Track().stay(900).go(0, 3000, 190, dt=5).fix(60, 0).stay(600)
    assert _reasons(track) == {"edge"}


def test_missing_way_back_is_dropped_and_a_small_loop_is_not():
    out = Track().stay(900).go(0, 700, 60).fix(1800, 0).stay(600)
    assert _reasons(out) == {"snap"}
    loop = Track().stay(900).go(0, 140, 18, dt=1).go(140, 0, 18, dt=1).stay(600)
    assert _dropped(loop) == []


def test_tunnel_is_no_teleport():
    """Without satellites a tracker repeats its last place at 0 km/h, then goes on where the car is."""
    track = Track().stay(400).go(0, 30, 20, dt=1)
    for _ in range(60):
        track.fix(1, 30)
    track.go(1100, 1700, 60, dt=1).go(1700, 0, 60, dt=1).stay(600)
    assert _dropped(track) == []


# ── the window ────────────────────────────────────────────────────────────────


def _plain(fixes, p, cfg):
    if len(fixes) < 5 or fixes[-1].t - fixes[0].t < cfg.anchor_span_sec:
        return None
    lat, lon = median(q.lat for q in fixes), median(q.lon for q in fixes)
    scatter = median(_m(q.lat, q.lon, lat, lon) for q in fixes)
    bar = cfg.bar_k * max(scatter, cfg.scatter_floor_m)
    if scatter > cfg.anchor_scatter_m or _m(p.lat, p.lon, lat, lon) <= bar:
        return None
    return lat, lon, bar


def test_quick_window_finds_the_same_dwell_as_a_pass_over_all_fixes():
    rng, cfg = random.Random(5), DespikeConfig(max_window_points=60)
    seen = 0
    for spread in (5, 40, 90, 110, 160, 600):
        win, t = _Window(cfg), 0.0
        for i in range(400):
            t += rng.choice([1, 10, 30, 200])
            p = DPoint(
                i,
                t,
                LON + rng.gauss(0, spread) * DEG_PER_M,
                LAT + rng.gauss(0, spread) * DEG_PER_M,
                0.0,
                5.0,
            )
            assert win.left_by(p) == _plain(list(win.fixes), p, cfg)
            seen += win.left_by(p) is not None
            win.add(p)
            assert t - win.fixes[0].t <= cfg.window_sec and len(win.fixes) <= 60
    assert seen
