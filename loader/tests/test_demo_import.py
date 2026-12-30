"""The demo data's job (demo_import.py) and its archive (demo/demo_archive.py)."""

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


def test_the_taxis_day_is_laid_on_each_of_the_last_fourteen_days_by_its_shift():
    now = zurich_ms(2026, 12, 30, 12)
    # one day from 03:00 to 03:00: a fix at its start, at noon and just before its end
    t = [3 * archive.HOUR_MS, 12 * archive.HOUR_MS, 26 * archive.HOUR_MS]
    got = [ms for _, ms in archive.laid_daily({"t": t}, now)]
    assert got == sorted(got)
    # 02:00 is the end of the turn of the day before; 12:00 today is now itself
    assert got[-3:] == [zurich_ms(2026, 12, 30, h) for h in (2, 3, 12)]
    # both ends of the fourteen days are in
    assert got[0] == now - 14 * 86_400_000 and len(got) == 3 * 14 + 1
    # 26:00 and 03:00 of the block's clock, 200 minutes on
    shifted = [ms for _, ms in archive.laid_daily({"t": t}, now, 200)]
    assert shifted[-2:] == [zurich_ms(2026, 12, 30, h, 20) for h in (5, 6)]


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
    n = demo_import._copy_lines(out, "osmand", 5, columns, [(0, 1000)], notes=True, sign=-1)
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
    demo_import._copy_lines(sent, "osmand", 5, columns, [(0, 1000)], notes=True, sign=1)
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
    """A cursor for a whole load: the devices there are, and what is written and added."""

    def __init__(self, devices):
        self.devices, self.written, self.places, self.sql = devices, [], [], ""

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
            self.written.append(params[1])

    def copy_expert(self, sql, out):
        pass

    def fetchone(self):
        return (True,) if "information_schema" in self.sql else (None,)

    def fetchall(self):
        return list(self.devices.items()) if self.sql.startswith("SELECT substr") else []

    def commit(self):
        pass


def test_both_taxis_get_the_one_day_and_no_places(monkeypatch):
    day = block(t=[0], lon=[1], lat=[1])
    monkeypatch.setattr(archive, "read", lambda: iter([(people.TAXI_DAY, 10, day)]))
    km = Loading({"retired": 4, "taxi1": 5, "taxi2": 6})
    params = {"server_id": "osmand", "demo_devices": [4, 5, 6], "now": zurich_ms(2026, 12, 30, 12)}
    status, _ = demo_import.load(km, 1, params, 7, lambda: False, lambda: None)
    assert status == "done" and km.written == [5, 6]
    assert km.places == ["Home · Retired"]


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
