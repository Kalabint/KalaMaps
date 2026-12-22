"""pruner_core._Window keeps the window's coordinates and speeds sorted and cuts distance
work short. Every answer must be the one of a plain recomputation over the same fixes, to the
last bit: random windows with ties, equal timestamps and spreads on both sides of the radius."""

import os
import random
import sys
from statistics import median

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pruner_core import Point, _m, _Window  # noqa: E402


def _random_point(rnd, i, t, lat0, spread_m):
    # a coarse grid and a few speeds: many equal coordinates and speeds
    step = spread_m / 4 / 111_195.0
    return Point(
        i,
        t,
        8.0 + rnd.randint(-6, 6) * step,
        lat0 + rnd.randint(-6, 6) * step,
        rnd.choice([0.0, 0.5, 2.778, 3.0, rnd.uniform(0, 90)]),
    )


def test_window_matches_a_plain_recomputation():
    rnd = random.Random(11)
    short_cut = computed = inside = outside = 0
    for trial in range(300):
        lat0 = rnd.choice([0.0, 47.0, -33.9, 69.6])
        spread = rnd.choice([0.5, 3.0, 8.0, 12.0, 40.0, 400.0])
        t = 1.7e9
        plain = [_random_point(rnd, 0, t, lat0, spread)]
        win = _Window(plain[0])
        for i in range(1, 120):
            t += rnd.choice([0.0, 0.1, 1.0, 60.0])  # equal timestamps included
            p = _random_point(rnd, i, t, lat0, spread)
            plain.append(p)
            win.append(p)
            while len(plain) > 1 and rnd.random() < 0.45:
                plain.pop(0)
                win.popleft()
            assert list(win.points) == plain and len(win) == len(plain)
            lat, lon = median(q.lat for q in plain), median(q.lon for q in plain)
            assert win.centre() == (lat, lon)
            assert win.speed() == median(q.speed for q in plain)
            for floor in (8.0, 2.0):
                dist = [_m(q.lat, q.lon, lat, lon) for q in plain]
                want = max(floor, median(dist))
                assert win.scatter(lat, lon, floor) == want
                short_cut += want == floor
                computed += want > floor
                assert win.all_within(lat, lon, floor) == (max(dist) < floor)
                inside += max(dist) < floor
                outside += max(dist) >= floor
    # the data reaches both sides of every early exit
    assert min(short_cut, computed, inside, outside) > 1000


def test_scatter_at_the_floor():
    # every fix at the same place, and every fix just beyond the radius
    here = [Point(i, float(i), 8.0, 47.0, 0.0) for i in range(5)]
    win = _Window(here[0])
    for p in here[1:]:
        win.append(p)
    assert win.scatter(47.0, 8.0, 8.0) == 8.0
    assert win.all_within(47.0, 8.0, 8.0)
    away = 47.0 + 9.0 / 111_195.0
    assert win.scatter(away, 8.0, 8.0) == _m(47.0, 8.0, away, 8.0) > 8.0
    assert not win.all_within(away, 8.0, 8.0)
