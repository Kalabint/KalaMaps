"""The demo data's job (demo_import.py) and its archive (demo/demo_archive.py)."""

import functools
import io
import json
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "pruner"))

import demo_import  # noqa: E402

import pruner  # noqa: E402

people, archive = demo_import._demo()


def zurich_ms(*wall):
    return int(datetime(*wall, tzinfo=people.TZ).timestamp() * 1000)


def block(**rows):
    columns = {name: [""] * len(rows["t"]) for name in archive.COLUMNS}
    return {**columns, **rows}


def test_a_block_comes_back_as_it_was_written(tmp_path):
    written = block(
        t=["60000", "1000"],
        lon=["800000", "-3"],
        lat=["4700000", "5"],
        speed=["19.4", ""],
        attributes=['{"a":"b\\"c"}', "{}"],
    )
    archive.write(
        tmp_path / "a.xz",
        [("early", 10, written), ("early", 9, block(t=["5"], lon=["1"], lat=["1"]))],
    )
    (key, week, got), (_, older, _) = archive.read(tmp_path / "a.xz")
    assert (key, week, older) == ("early", 10, 9)
    assert (got["t"], got["lon"], got["lat"]) == (
        [60000, 61000],
        [800000, 799997],
        [4700000, 4700005],
    )
    assert got["speed"] == ["19.4", ""] and got["attributes"] == written["attributes"]


def test_the_weeks_end_with_the_current_one_on_the_local_clock():
    now = zurich_ms(2026, 12, 30, 12)
    monday = archive.monday_of(now)
    assert monday == datetime(2026, 10, 19)
    epoch = archive.clock(monday)
    # the Monday after the autumn change is still at the same time of day
    assert epoch(2 * archive.WEEK_MS + 8 * archive.HOUR_MS) == zurich_ms(2026, 11, 2, 8)
    spring = archive.clock(datetime(2026, 3, 23))
    two_thirty = 6 * 86_400_000 + 2 * archive.HOUR_MS + 1_800_000
    assert spring(two_thirty) is None
    assert spring(two_thirty + archive.HOUR_MS) == zurich_ms(2026, 3, 29, 3, 30)


def test_rows_older_than_ten_weeks_or_still_to_come_are_left_out():
    now = zurich_ms(2026, 12, 30, 12)
    monday = archive.monday_of(now)
    wall = [(2026, 10, 21, 11, 59), (2026, 10, 21, 13), (2026, 12, 30, 12), (2026, 12, 30, 12, 1)]
    t = [int((datetime(*w) - monday).total_seconds() * 1000) for w in wall]
    # ten weeks before noon in winter is 13:00 of a summer day on the clock
    got = [ms for _, ms in archive.laid({"t": t}, archive.clock(monday), now)]
    assert got == [zurich_ms(*wall[1]), zurich_ms(*wall[2])]


def test_the_taxis_loop_is_laid_round_after_round_over_one_ring():
    now = zurich_ms(2026, 12, 30, 12)
    t = [0, 1_000_000]
    rounds = list(archive.laid_loops({"t": t}, now))
    # the newest round first
    assert rounds[0][0][1] > rounds[1][0][1]
    got = [ms for turn in reversed(rounds) for _, ms in turn]
    ring = people.TAXI_RING_MS
    assert got == sorted(got) and now - ring < got[0] and got[-1] <= now
    assert {ms % people.LOOP_MS for ms in got} == {0, 1_000_000}
    # no round of the window is missing: they follow each other by the loop's length
    starts = [ms for ms in got if ms % people.LOOP_MS == 0]
    assert {b - a for a, b in zip(starts, starts[1:])} == {people.LOOP_MS}
    assert got[0] - (now - ring) < people.LOOP_MS and now - got[-1] < people.LOOP_MS
    later = [ms for turn in archive.laid_loops({"t": t}, now, 11_315) for _, ms in turn]
    assert {(ms - 11_315_000) % people.LOOP_MS for ms in later} == {0, 1_000_000}
    at = 1000 * people.LOOP_MS
    once = [ms for turn in archive.laid_loops({"t": [0]}, at) for _, ms in turn]
    assert once == [at - i * people.LOOP_MS for i in range(6)]


def test_a_row_as_copy_reads_it():
    out = io.StringIO()
    columns = block(
        t=[0],
        lon=[800000],
        lat=[4700000],
        attributes=['{"a":"\\\\"}'],
        d_log2=["7"],
        claimed=["2"],
        idsum=["-3000"],
    )
    n = demo_import._copy_lines(out, "osmand", 5, columns, [(0, 1000)], sign=-1)
    line = out.getvalue().rstrip("\n").split("\t")
    assert n == 1
    assert line[:5] == [
        "osmand",
        "-1000",
        "5",
        "1970-01-01 00:00:01",
        "SRID=4326;POINT(8.00000 47.00000)",
    ]
    assert line[5:9] == ["\\N"] * 4
    assert line[9] == '{"a":"\\\\\\\\"}'  # COPY's escape of each backslash
    # the two fixes it stands for were 1 and 2 s before: their ids were 0 and 1000 - 2000
    assert line[10:] == ["7", "\\N", "2", "1000", "\\N"]

    # the taxi's: ids as of fixes that were sent, those two 1 and 2 s before at 0 and -1000
    sent = io.StringIO()
    demo_import._copy_lines(sent, "osmand", 5, columns, [(0, 1000)], sign=1)
    line = sent.getvalue().rstrip("\n").split("\t")
    assert (line[1], line[13]) == ("1000", "-1000")


class Cursor:
    def __init__(self, marker):
        self.marker, self.sql = marker, []

    def execute(self, sql, params=()):
        assert sql.count("%s") == len(params)
        self.sql.append((" ".join(sql.split()), params))

    def fetchone(self):
        return self.marker


def test_only_a_demo_device_takes_places_and_jobs_along():
    other = Cursor(None)
    demo_import.forget(other, "osmand", 3)
    assert len(other.sql) == 1 and "LIKE 'demo:%%'" in other.sql[0][0]

    cur = Cursor(("retired",))
    demo_import.forget(cur, "osmand", 3)
    assert cur.sql[1][0].startswith("DELETE FROM km_jobs")
    home = next(p for p in people.PEOPLE if p.key == "retired").home
    assert [params for sql, params in cur.sql if "km_user_places" in sql] == [home]


class Loading:
    """A cursor for a whole load: the devices there are, what each commit holds, and the
    places added."""

    def __init__(self, devices):
        self.devices, self.places, self.sql = devices, [], ""
        self.commits, self.open, self.percent = [], [], []

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=()):
        self.sql = sql
        if sql.startswith("INSERT INTO km_user_places"):
            self.places.append(params[1])
        elif sql.startswith("DELETE FROM km_pruned"):
            self.open.append((params[1], params[2]))
        elif sql.startswith("UPDATE km_jobs SET progress"):
            self.percent.append(json.loads(params[0])["pct"])

    def copy_expert(self, sql, out):
        pass

    def fetchone(self):
        return (None,)

    def fetchall(self):
        return list(self.devices.items()) if self.sql.startswith("SELECT substr") else []

    def commit(self):
        if self.open:
            self.commits.append(self.open)
            self.open = []


READ, SIZES = archive.read, archive.sizes


def a_load(monkeypatch, tmp_path, stop=lambda: False):
    """A load of an invented archive: a row in each of two weeks of one person, and the
    taxis' loop of one row."""
    now = zurich_ms(2026, 12, 30, 18)
    this, last = ((10 * archive.WEEK_MS), (9 * archive.WEEK_MS))
    one = {"lon": ["1"], "lat": ["1"]}
    path = tmp_path / "a.xz"
    archive.write(
        path,
        [
            (people.TAXI_LOOP, 10, block(t=[str(archive.HOUR_MS)], **one)),
            ("retired", 10, block(t=[str(this)], **one)),
            ("retired", 9, block(t=[str(last)], **one)),
        ],
    )
    monkeypatch.setattr(archive, "read", functools.partial(READ, path))
    monkeypatch.setattr(archive, "sizes", functools.partial(SIZES, path))
    km = Loading({"retired": 4, "taxi1": 5, "taxi2": 6})
    params = {"server_id": "osmand", "demo_devices": [4, 5, 6], "now": now}
    return km, demo_import.load(km, 1, params, 7, stop, lambda: None)


def test_the_newest_week_then_the_taxis_round_by_round_then_the_older_weeks(monkeypatch, tmp_path):
    km, (status, result) = a_load(monkeypatch, tmp_path)
    assert status == "done"
    devices = [[device for device, _span in commit] for commit in km.commits]
    assert devices[0] == devices[-1] == [4]
    rounds = devices[1:-1]
    # one ring holds 6 rounds of the loop, and both taxis go in one commit
    assert len(rounds) in (6, 7) and rounds[1:-1] == [[5, 6]] * (len(rounds) - 2)
    spans = [commit[0][1] for commit in km.commits[1:-1]]
    assert spans == sorted(spans, reverse=True)
    assert km.percent == sorted(km.percent) and km.percent[-1] == 100
    assert km.places == ["Home · Retired"]
    assert result == {"kept": 2 + sum(len(r) for r in rounds)}


def test_a_stopped_load_leaves_whole_steps_and_writes_them_again(monkeypatch, tmp_path):
    calls = iter([False, False, False, True])
    km, ended = a_load(monkeypatch, tmp_path, lambda: next(calls))
    assert ended is None and len(km.commits) == 3
    whole, _ = a_load(monkeypatch, tmp_path)
    # the next run begins again, each step in place of the same span of the same device
    assert whole.commits[:3] == km.commits


def test_the_newest_fix_is_a_raw_row_the_pruner_stays_short_of():
    newest = datetime(2026, 12, 30, 12)
    cur = Cursor((newest,))
    demo_import._complete(cur, "osmand", 3)
    assert cur.sql[0][0].startswith("INSERT INTO km_positions")
    assert cur.sql[0][0].endswith("ON CONFLICT (server_id, deviceid, id) DO NOTHING")
    state = json.loads(cur.sql[-1][1][2])
    at = newest.replace(tzinfo=timezone.utc).timestamp()
    assert state["last_fixtime"] > at and state["despiked_seen"] > at
    # the pruner's ceiling is HORIZON_S short of the row for as long as no newer one comes
    now = at + 10 * 365 * 86_400
    ceiling = pruner.commit_ceiling(at, state, now)[0]
    assert ceiling < at
