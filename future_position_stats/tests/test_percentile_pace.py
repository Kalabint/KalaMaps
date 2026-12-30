"""Percentile pace: pct_of / speed_at, the ladder pooling, and integrate(pace=...).

The "cell" pace is checked against the integrate that preceded the percentile pace (copied below as
the reference). The DB test reads km_h3_agg read-only and skips when the postgis is not reachable.
"""

import math
import os
import sys
import time

import h3
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import flow_field as F  # noqa: E402
import path_integrator as P  # noqa: E402
from h3_utils import child_range  # noqa: E402
from test_flow_field_tiles import BERN, db  # noqa: E402,F401

LAD = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0]


def test_pct_of_clamps_and_interpolates():
    assert P.pct_of(5.0, LAD) == 0.1
    assert P.pct_of(10.0, LAD) == 0.1
    assert P.pct_of(95.0, LAD) == 0.9
    assert P.pct_of(90.0, LAD) == pytest.approx(0.9)
    assert P.pct_of(25.0, LAD) == pytest.approx(0.25)
    assert P.pct_of(50.0, LAD) == pytest.approx(0.5)


def test_speed_at_interpolates_and_round_trips():
    assert P.speed_at(0.1, LAD) == pytest.approx(10.0)
    assert P.speed_at(0.9, LAD) == pytest.approx(90.0)
    assert P.speed_at(0.25, LAD) == pytest.approx(25.0)
    for v in (10.0, 17.0, 44.4, 63.0, 90.0):
        assert P.speed_at(P.pct_of(v, LAD), LAD) == pytest.approx(v)


def test_flat_ladder_step_is_midpoint():
    flat = [30.0] * 9
    assert P.pct_of(30.0, flat) == 0.1
    assert P.pct_of(31.0, flat) == 0.9


def _pool_field(rows, hour=8):
    """A field over one cell whose decile rows are given as {(dir, hour): (n, deciles)}."""
    f = F.H3FlowField(None, hour)
    lat, lon = 46.948, 7.4474
    cell = int(h3.latlng_to_cell(lat, lon, 12), 16)
    F._dcache.clear()
    # synthetic bins 30 deg wide, centred on 15 + 30i: the pooling is under test, not the geometry
    bins = [(i, 30.0 * i + 15.0, 30.0) for i in range(12)]
    F._dcache[cell] = (time.monotonic() + 600, rows, bins)
    return f, lat, lon


def _d(x):
    return [x] * 9


def test_pool_hour_alone_wins_when_enough():
    f, la, lo = _pool_field({(2, 8): (10, _d(40.0)), (2, 7): (50, _d(10.0))})
    assert f.ladder(la, lo, 75.0) == _d(40.0)  # sector 2 = bearings 60..90


def test_pool_hour_window_when_hour_thin():
    f, la, lo = _pool_field({(2, 8): (4, _d(40.0)), (2, 9): (6, _d(20.0)), (2, 3): (99, _d(5.0))})
    assert f.ladder(la, lo, 75.0) == pytest.approx(_d(28.0))  # (4*40+6*20)/10


def test_pool_all_hours_last():
    f, la, lo = _pool_field({(2, 3): (12, _d(5.0))})
    assert f.ladder(la, lo, 75.0) == _d(5.0)


def test_pool_sector_then_neighbours_within_hour():
    f, la, lo = _pool_field({(2, 8): (4, _d(40.0)), (1, 8): (3, _d(30.0)), (3, 8): (3, _d(10.0))})
    assert f.ladder(la, lo, 75.0) == pytest.approx(_d(28.0))  # (160+90+30)/10
    # the neighbour wraps: sector 0 neighbours 11
    f, la, lo = _pool_field({(0, 8): (5, _d(10.0)), (11, 8): (5, _d(30.0))})
    assert f.ladder(la, lo, 5.0) == pytest.approx(_d(20.0))


def test_pool_hour_beats_sector_widening():
    # hour alone with neighbour sectors reaches QMIN_N before the hour window with sector alone
    f, la, lo = _pool_field({(2, 8): (4, _d(40.0)), (1, 8): (6, _d(20.0)), (2, 9): (50, _d(90.0))})
    assert f.ladder(la, lo, 75.0) == pytest.approx(_d(28.0))


def test_pool_below_qmin_is_none():
    assert P.QMIN_N == 10
    f, la, lo = _pool_field({(2, 8): (4, _d(40.0)), (5, 3): (5, _d(20.0))})
    assert f.ladder(la, lo, 75.0) is None
    f, la, lo = _pool_field({})
    assert f.ladder(la, lo, 75.0) is None


# ---- integrate -------------------------------------------------------------------------------


def _ref_integrate(field, lat, lon, heading, kmh, horizon_s):
    """integrate as it was before the percentile pace (git show dev:future_position_stats/path_integrator.py)."""
    out = [(0.0, lat, lon, kmh, heading)]
    h = heading
    v = max(kmh, P.V_FLOOR)
    t = 0.0
    narrow = list(P._frange(-P.FAN_DEG, P.FAN_DEG, P.FAN_STEP))
    wide = list(P._frange(-P.WIDE_DEG, P.WIDE_DEG, P.FAN_STEP))

    def search(fan, hw, min_n):
        best = None
        for d in fan:
            b = (h + d) % 360
            tla, tlo = P.advance(lat, lon, b, P.STEP_M)
            turn = max(0.0, math.cos(math.radians(d))) ** P.TURN_P
            br = math.radians(b)
            for m in field.modes(tla, tlo, b, hw):
                if m["n"] < min_n or m["weight"] <= 0:
                    continue
                al = (m["sum_cos"] * math.cos(br) + m["sum_sin"] * math.sin(br)) / m["weight"]
                if al <= 0:
                    continue
                vc = (
                    1.0
                    if m["mean_kmh"] is None
                    else math.exp(-(((m["mean_kmh"] - v) / (P.SIG_V * max(v, 15.0))) ** 2))
                )
                score = al * math.log1p(m["n"]) * turn * vc
                if best is None or score > best[0]:
                    best = (score, b, tla, tlo)
        return best

    steps = 0
    while t < horizon_s and steps < P.MAX_STEPS:
        steps += 1
        best = search(narrow, P.HW, P.MIN_N)
        if best is None:
            best = search(wide, min(90.0, P.HW * 1.5), 1)
        if best is None:
            break
        _, b, lat, lon = best
        h = P._blend(h, b, P.ALPHA)
        dt = P.STEP_M / max(v, P.V_FLOOR) * 3.6
        vt = field.speed(lat, lon, b, P.HW)
        if vt and vt > 0:
            v = max(P.V_FLOOR, v + (vt - v) * (1.0 - math.exp(-dt / P.TAU_S)))
        t += dt
        out.append((t, lat, lon, v, h))
    return out


class _Field:
    """A road due north from (47, 7.5): every cell within 20 km of it carries one mode heading 0 deg."""

    LAT0, LON0 = 47.0, 7.5

    def __init__(self, ladder_fn=None, mean=50.0):
        self.mean = mean
        self.ladder_fn = ladder_fn
        self.prefetched = []

    def _on(self, lat, lon):
        return abs(lon - self.LON0) < 0.0004 and lat >= self.LAT0 - 0.001

    def modes(self, lat, lon, bearing, hw):
        if not self._on(lat, lon):
            return []
        return [
            {
                "sec": 0,
                "n": 50,
                "weight": 1000.0,
                "sum_cos": 1000.0,
                "sum_sin": 0.0,
                "mean_kmh": self.mean,
            }
        ]

    def speed(self, lat, lon, bearing, hw):
        return self.mean if self._on(lat, lon) else None

    def prefetch_deciles(self, cells):
        self.prefetched.append(set(cells))

    def ladder(self, lat, lon, bearing):
        return self.ladder_fn(lat, lon) if self.ladder_fn else None


def test_cell_pace_equals_previous_implementation():
    f = _Field()
    for kmh in (20.0, 50.0, 90.0):
        got = P.integrate(f, 47.0, 7.5, 0.0, kmh, 60.0, pace="cell")
        assert got == _ref_integrate(f, 47.0, 7.5, 0.0, kmh, 60.0)
    assert len(got) > 5
    assert f.prefetched == []


def test_field_without_ladder_falls_back_to_cell():
    class Plain:
        def __init__(self, inner):
            self.modes, self.speed = inner.modes, inner.speed

    f = Plain(_Field())
    assert P.integrate(f, 47.0, 7.5, 0.0, 30.0, 60.0, pace="pct") == _ref_integrate(
        f, 47.0, 7.5, 0.0, 30.0, 60.0
    )
    assert P.integrate(f, 47.0, 7.5, 0.0, 30.0, 60.0) == _ref_integrate(
        f, 47.0, 7.5, 0.0, 30.0, 60.0
    )


def _ladder_by_lat(lat, lon):
    # cells further north are faster; the deciles span +-20 km/h around a base
    base = 40.0 + (lat - 47.0) * 2000.0
    return [base + 5.0 * (k - 4) for k in range(9)]


@pytest.mark.parametrize("p", [0.1, 0.9])
def test_pct_pace_stays_on_its_percentile(p):
    f = _Field(ladder_fn=_ladder_by_lat, mean=50.0)
    start = P.speed_at(p, _ladder_by_lat(47.0, 7.5))
    pts = P.integrate(f, 47.0, 7.5, 0.0, start, 120.0, pace="pct")
    assert len(pts) > 10
    # the walk's speed is pulled to the percentile target of the cell it stands in
    for _, la, lo, v, _h in pts[-5:]:
        target = P.speed_at(p, _ladder_by_lat(la, lo))
        assert v == pytest.approx(target, rel=0.15)
    # and ends ordered by percentile: a 90th-percentile vehicle is faster than a 10th
    if p == 0.9:
        slow = P.integrate(
            f, 47.0, 7.5, 0.0, P.speed_at(0.1, _ladder_by_lat(47.0, 7.5)), 120.0, pace="pct"
        )
        assert pts[-1][3] > slow[-1][3] and pts[-1][1] > slow[-1][1]


def test_pct_pace_holds_speed_without_ladder():
    f = _Field(ladder_fn=lambda la, lo: None)
    pts = P.integrate(f, 47.0, 7.5, 0.0, 33.0, 60.0, pace="pct")
    assert all(p[3] == pytest.approx(33.0) for p in pts)


def test_default_pace_is_the_module_constant():
    f = _Field(ladder_fn=_ladder_by_lat)
    assert P.PACE == "pct"
    assert P.integrate(f, 47.0, 7.5, 0.0, 40.0, 60.0) == P.integrate(
        f, 47.0, 7.5, 0.0, 40.0, 60.0, pace="pct"
    )


# ---- DB --------------------------------------------------------------------------------------


def test_ladder_from_db_is_nine_non_decreasing_values(db):  # noqa: F811
    cur = db.cursor()
    cur.execute("SELECT 1 FROM km_h3_agg LIMIT 1")
    lo, hi = child_range(BERN, F.CELL_RES)
    cur.execute(
        "SELECT h3_index, direction_bin, hour_of_day, n FROM km_h3_agg "
        "WHERE h3_index BETWEEN %s AND %s ORDER BY n DESC LIMIT 1",
        (lo, hi),
    )
    row = cur.fetchone()
    if row is None:
        pytest.skip("no km_h3_agg rows in the Bern station tile in this database")
    cell, dirbin, hour, n = int(row[0]), int(row[1]), int(row[2]), int(row[3])
    if n < P.QMIN_N:
        pytest.skip("busiest cell in the Bern tile has fewer passes than QMIN_N")
    F._dcache.clear()
    field = F.H3FlowField(cur, hour)
    field.prefetch_deciles([cell])
    assert len(F._dcache[cell][1]) >= 1
    lat, lon = h3.cell_to_latlng(h3.int_to_str(cell))
    centre = dict((b, c) for b, c, _w in F._dcache[cell][2])[dirbin]
    lad = field.ladder(lat, lon, centre)
    assert lad is not None and len(lad) == 9
    assert all(b >= a - 1e-9 for a, b in zip(lad, lad[1:]))
    F._dcache.clear()
