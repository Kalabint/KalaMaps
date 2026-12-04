"""unroll_route: each cell's cum_km is the middle of its stretch along the route (from
where the route enters it to where it enters the next cell), so a cell drawn centred on
it lines up with a trace drawn by distance."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import types  # noqa: E402

import h3  # noqa: E402

# db.py's pool connects at import; unroll_route needs no database.
sys.modules.setdefault("db", types.SimpleNamespace(get_conn=None))
import bp_route_stats as rs  # noqa: E402

LAT0, LON0 = 10.0, 20.0  # synthetic, far from anyone
M_LAT = 1 / 111_320.0


def _line(length_m, step_m=5.0):
    n = int(length_m / step_m)
    return [[LON0, LAT0 + i * step_m * M_LAT] for i in range(n + 1)]


def _true_middles(coords):
    """Each cell's middle, measured by walking the line in 0.5 m steps."""
    first, last, walked = {}, {}, 0.0
    for (lo1, la1), (lo2, la2) in zip(coords, coords[1:]):
        d = rs.h3_utils.haversine_m(lo1, la1, lo2, la2)
        k = max(1, int(d / 0.5))
        for i in range(k):
            f = i / k
            c = int(h3.latlng_to_cell(la1 + (la2 - la1) * f, lo1 + (lo2 - lo1) * f, rs.H3_RES), 16)
            first.setdefault(c, walked + d * f)
            last[c] = walked + d * f
        walked += d
    return {c: (first[c] + last[c]) / 2 for c in first}


def test_positions_stay_in_route_order():
    cells = rs.unroll_route(_line(600))
    kms = [c[5] for c in cells]
    assert kms == sorted(kms)


def test_cell_position_is_its_middle_not_its_entry():
    coords = _line(600)
    cells = rs.unroll_route(coords)
    truth = _true_middles(coords)
    errs = [c[5] - truth[c[1]] for c in cells[1:-1] if c[1] in truth]
    mean = sum(errs) / len(errs)
    # The entry point sat about half a cell (8-9 m) early on average.
    assert abs(mean) < 2.0, mean


def test_last_cell_ends_at_the_route_end():
    coords = _line(300)
    cells = rs.unroll_route(coords)
    total = sum(rs.h3_utils.haversine_m(*a, *b) for a, b in zip(coords, coords[1:]))
    assert cells[-1][5] < total
    assert cells[-1][5] > cells[-2][5]
