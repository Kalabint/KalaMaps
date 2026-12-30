"""The passes through a tunnel: which stretches km_h3_jumps_set keeps (on a throwaway database,
see test_queue_weights_sql), which of them the readers take, and the walk going across.
Every coordinate is invented."""

import datetime as dt
import os
import sys

import h3

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bp_route_stats  # noqa: E402
import path_integrator  # noqa: E402
import speed_lookup  # noqa: E402
import test_queue_weights_sql  # noqa: E402

db, schema = test_queue_weights_sql.db, test_queue_weights_sql.schema

LAT, LON = 10.0, 20.0
KM = 1 / 111.195  # degrees of latitude
T0 = dt.datetime(2026, 1, 5, 8, 0, 0)


def _drive(cur, device, beads):
    """beads: (seconds after T0, km north of LAT, km/h)"""
    for i, (s, km, kmh) in enumerate(beads):
        cur.execute(
            "INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed) VALUES "
            "('__jumps__', %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s)",
            (i + 1, device, T0 + dt.timedelta(seconds=s), LON, LAT + km * KM, kmh / 1.852),
        )
    cur.execute(
        "INSERT INTO system_cursors (worker_name, server_id, device_id, last_pos_id, last_fixtime) "
        "VALUES ('h3', '__jumps__', %s, %s, %s)",
        (device, len(beads), T0 + dt.timedelta(seconds=beads[-1][0])),
    )


def _passes(cur, device):
    cur.execute("SELECT km_h3_jumps_set('__jumps__', %s, '-infinity', 'infinity')", (device,))
    cur.execute(
        "SELECT EXTRACT(EPOCH FROM t - %s)::int, seconds::int, round(metres / 1000)::int "
        "FROM km_h3_jumps WHERE server_id = '__jumps__' AND device_id = %s ORDER BY t",
        (T0, device),
    )
    return cur.fetchall()


def test_a_silent_and_a_frozen_tracker_give_the_time_from_the_last_place_known(db):
    cur = db.cursor()
    _drive(cur, 1, [(0, 0.0, 90), (1, 0.025, 90), (171, 3.025, 90), (172, 3.05, 90)])
    # the same tunnel by a tracker that repeats its place at speed 0 and jumps in one second
    frozen = [(0, 0.0, 90), (1, 0.025, 90), (2, 0.025, 0), (90, 0.025, 0), (170, 0.025, 0)]
    _drive(cur, 2, frozen + [(171, 3.025, 90)])
    assert _passes(cur, 1) == [(1, 170, 3)]
    assert _passes(cur, 2) == [(1, 170, 3)]
    # made again it is the same rows, and a device leaving the statistics takes them along
    assert _passes(cur, 2) == [(1, 170, 3)]
    cur.execute("SELECT km_h3_drop('__jumps__', 2)")
    cur.execute("SELECT count(*) FROM km_h3_jumps WHERE server_id = '__jumps__'")
    assert cur.fetchone()[0] == 1


def test_no_pass_after_a_trip_ended_under_a_kilometre_or_from_a_sparse_tracker(db):
    cur = db.cursor()
    _drive(cur, 3, [(0, 0.0, 90), (1, 0.025, 90), (1000, 3.025, 90)])  # over 15 min
    _drive(cur, 4, [(0, 0.0, 90), (1, 0.025, 90), (30, 0.825, 90)])  # 800 m
    _drive(cur, 5, [(0, 0.0, 90), (60, 1.5, 90), (120, 3.0, 90)])  # a fix a minute
    assert [_passes(cur, d) for d in (3, 4, 5)] == [[], [], []]


class Passes:
    """A cursor over the list: (entry, exit, km/h, hour), entry and exit as (lat, lon)."""

    def __init__(self, passes):
        self.rows = [
            (int(h3.latlng_to_cell(*a, 12), 16), int(h3.latlng_to_cell(*z, 12), 16), v, hour, 3000)
            for a, z, v, hour in passes
        ]

    def execute(self, _sql, _params=None):
        pass

    def fetchall(self):
        return self.rows


IN, OUT = (LAT, LON), (LAT + 3 * KM, LON)


def test_a_hole_takes_the_passes_in_at_its_start_and_out_at_its_end():
    cur = Passes([(IN, OUT, 60.0, 8), (IN, OUT, 80.0, 9), (OUT, IN, 30.0, 8)])
    assert speed_lookup.jump_over(cur, IN, OUT)[1] == [60.0, 80.0]
    # a walk ahead: only those that come out ahead of it
    assert speed_lookup.jump_over(cur, IN, heading=10)[1] == [60.0, 80.0]
    assert speed_lookup.jump_over(cur, IN, heading=180) is None
    assert speed_lookup.jump_over(cur, (LAT - 2 * KM, LON), OUT) is None


def test_the_passes_of_the_hour_alone_once_there_are_enough():
    cur = Passes([(IN, OUT, 50.0, 8)] * 5 + [(IN, OUT, 90.0, 12)] * 9)
    assert speed_lookup.jump_over(cur, IN, OUT, hour=8)[1] == [50.0] * 5
    assert len(speed_lookup.jump_over(cur, IN, OUT, hour=3)[1]) == 14


def test_positions_in_a_jumped_hole_get_the_passes_as_their_distribution():
    cells = [
        (i, int(h3.latlng_to_cell(LAT + km * KM, LON, 12), 16), 0, 1, 0.0, km * 1000)
        for i, km in enumerate((0.0, 1.0, 2.0, 3.0))
    ]
    held = {bp_route_stats.cell_key(c[1], 0, 1): {} for c in (cells[0], cells[3])}
    cur = Passes([(IN, OUT, 60.0, 8), (IN, OUT, 80.0, 8)])
    rows = bp_route_stats.jumped_rows(cur, cells, held, accel=True)
    assert set(rows) == {bp_route_stats.cell_key(c[1], 0, 1) for c in cells[1:3]}
    row = next(iter(rows.values()))
    assert row["sum_speed"] / row["t"] == 70.0
    assert [row["cdf"][bp_route_stats.SPEED_EDGES.index(v)] for v in (58.0, 60.0, 80.0)] == [
        0.0,
        0.5,
        1.0,
    ]


class Tunnel:
    """A field with no cells at all and one tunnel from where the walk starts."""

    def modes(self, *_):
        return []

    def jump(self, lat, _lon, _heading):
        return (OUT, 72.0) if lat < LAT + KM else None


def test_the_walk_goes_across_at_the_passes_pace_and_stops_at_the_horizon():
    walk = path_integrator.integrate(Tunnel(), LAT, LON, 0.0, 50.0, 300)
    t, lat, lon, kmh, _ = walk[-1]
    assert (round(lat, 4), round(lon, 4), kmh) == (round(OUT[0], 4), LON, 72.0)
    assert abs(t - 150) < 2  # 3 km at 20 m/s
    short = path_integrator.integrate(Tunnel(), LAT, LON, 0.0, 50.0, 60)
    assert 60 <= short[-1][0] < 62


def test_a_longer_way_round_between_the_same_ends_keeps_the_fallback():
    cur = Passes([(IN, OUT, 60.0, 8)])
    over_the_hill = [(0, 0), (1, 1.5), (2, 1.5), (3, 0)]  # km north, km east
    cells = [int(h3.latlng_to_cell(LAT + n * KM, LON + e * KM, 12), 16) for n, e in over_the_hill]
    straight = [int(h3.latlng_to_cell(LAT + n * KM, LON, 12), 16) for n in range(4)]
    known = [True, False, False, True]
    assert speed_lookup.jumped_runs(cur, straight, known) == [(1, 3, [60.0])]
    assert speed_lookup.jumped_runs(cur, cells, known) == []
