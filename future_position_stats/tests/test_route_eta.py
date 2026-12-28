"""POST /route-eta against a made-up set of cell speeds: which cells a route's metres are priced by."""

import contextlib
import os
import sys
import types

import h3
import pytest
from flask import Flask

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
# importing db opens a connection pool; get_conn is replaced per test
sys.modules.setdefault("db", types.SimpleNamespace(get_conn=None))

import bp_route_eta  # noqa: E402
import h3_utils  # noqa: E402

# 500 m due north of an invented point, as a router sends a straight road: its two ends.
LAT, LON = 47.0, 8.0
END = [LON, LAT + 500 / 111_195]


def _cell(lat, lon):
    return int(h3.latlng_to_cell(lat, lon, 12), 16)


class _Cursor:
    """Answers the two reads of the endpoint; cells missing from `speeds` have no history."""

    def __init__(self, speeds):
        self.speeds, self.rows = speeds, []

    def execute(self, sql, params=None):
        if "km_dir_bins" in sql:
            self.rows = [(c, b, b * 30.0, 30.0) for c in params[0] for b in range(12)]
            return
        values = sql.split("VALUES", 1)[1].split("hour_now", 1)[0]
        rows = [r.strip().strip("(),").split(", ") for r in values.split("),\n") if "bigint" in r]
        self.rows = []
        for r in rows:
            cell = int(r[0].strip("( \n").split("::")[0])
            dist = float(r[3].split("::")[0])
            v = self.speeds.get(cell)
            self.rows.append((cell, dist, v, 2 if v else None, 0.0, 100.0 if v else None))

    def fetchall(self):
        return self.rows

    def close(self):
        pass


@pytest.fixture()
def post(monkeypatch):
    def run(speeds, coords):
        @contextlib.contextmanager
        def conn():
            class C:
                def cursor(self):
                    return _Cursor(speeds)

            yield C()

        monkeypatch.setattr(bp_route_eta, "get_conn", conn)
        with Flask("t").test_request_context(json={"coords": coords}, method="POST"):
            return bp_route_eta.route_eta().get_json()

    return run


def test_the_standing_at_a_vertex_does_not_price_the_road_after_it(post):
    # the first vertex's cell is a junction where one waits; the road beyond runs at 72 km/h
    speeds = {_cell(LAT + m / 111_195, LON): 72.0 for m in range(0, 501, 2)}
    speeds[_cell(LAT, LON)] = 5.0
    body = post(speeds, [[LON, LAT], END])
    assert body["eta_s"] == pytest.approx(25, abs=12)  # 360 s if the junction's cell priced it all
    assert body["cells_total"] > 15


def test_the_profile_counts_down_to_the_end_over_every_piece(post):
    speeds = {_cell(LAT + m / 111_195, LON): 36.0 for m in range(0, 501, 2)}
    mid = [LON, LAT + 250 / 111_195]
    body = post(speeds, [[LON, LAT], mid, END])
    length = h3_utils.haversine_m(LON, LAT, *END)
    assert body["eta_profile"][0] == pytest.approx(body["eta_s"], abs=0.2)
    assert body["eta_profile"][1] == pytest.approx(length / 2 / 10, abs=0.5)
    assert body["eta_profile"][2] == 0
