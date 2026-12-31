"""The demo's people (demo/): their files laid on the calendar and handed out in time."""

import gzip
import re
import sys
from datetime import UTC, date, datetime, timedelta
from itertools import islice
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "demo"))

import cars  # noqa: E402
import demo_people  # noqa: E402
import make_loop  # noqa: E402

ZURICH = ZoneInfo("Europe/Zurich")
HEADER = (
    "s,lat,lon,speed_kmh,course,altitude_m,accuracy_m,ignition,rpm,throttle,load,coolant_c,volt"
)


def write(tmp_path, *rows):
    path = tmp_path / "x.csv.gz"
    with gzip.open(path, "wt") as f:
        f.write("\n".join((HEADER, *rows)) + "\n")
    return path


def local(ms):
    return datetime.fromtimestamp(ms // 1000, ZURICH).replace(tzinfo=None)


def ms_of(*wall):
    return int(datetime(*wall, tzinfo=ZURICH).timestamp() * 1000)


def test_differences_add_up_and_empty_fields_are_left_out(tmp_path):
    path = write(
        tmp_path,
        "60,4700000,800000,36,0,500,0,1,900,,20,80,14.1",
        "30,5,-3,,,,0,0,,,,,",
    )
    (first_ms, first), (second_ms, second) = islice(demo_people.fixes(path, date(2026, 3, 2)), 2)
    assert local(first_ms) == datetime(2026, 3, 2, 0, 1)
    assert second_ms - first_ms == 30_000
    assert first["coords"] == {
        "latitude": 47.0,
        "longitude": 8.0,
        "speed": 10.0,
        "heading": 0,
        "altitude": 500,
    }
    assert first["extras"] == {
        "io36": 900,
        "io31": 20,
        "io32": 80,
        "power": 14.1,
        "ignition": True,
    }
    assert second["coords"] == {"latitude": 47.00005, "longitude": 7.99997}
    assert second["extras"] == {"ignition": False}
    assert "is_moving" not in second


def test_further_fixes_of_a_second_go_to_its_end(tmp_path):
    path = write(
        tmp_path,
        "60,4700000,800000,0,0,0,0,1,,,,,",
        "0,1,0,0,0,0,0,1,,,,,",
        "1,1,0,0,0,0,0,1,,,,,",
        "0,1,0,0,0,0,0,1,,,,,",
        "0,1,0,0,0,0,0,1,,,,,",
        "1,1,0,0,0,0,0,1,,,,,",
    )
    monday = date(2026, 3, 2)
    ids = [ms for ms, _ in islice(demo_people.fixes(path, monday), 6)]
    assert [ms - ids[0] for ms in ids] == [0, 991, 1000, 1991, 1992, 2000]
    # A restart reads the stored last fix as KalaMaps spells it, to the millisecond.
    for i, ms in enumerate(ids[:-1]):
        stored = datetime.fromtimestamp(ms // 1000, UTC).strftime("%Y-%m-%dT%H:%M:%S")
        after = cars.iso_ms(f"{stored}.{ms % 1000:03d}Z")
        assert next(demo_people.fixes(path, monday, after))[0] == ids[i + 1]


@pytest.mark.parametrize("monday", [date(2026, 3, 23), date(2026, 10, 19)])
def test_the_local_clock_is_kept_over_a_change_of_summer_time(tmp_path, monday):
    # Sunday 08:00 before the change, and the Monday after it.
    path = write(
        tmp_path,
        f"{6 * 86400 + 8 * 3600},4700000,800000,0,0,0,0,0,,,,,",
        "86400,0,0,0,0,0,0,0,,,,,",
    )
    got = [local(ms) for ms, _ in islice(demo_people.fixes(path, monday), 2)]
    sunday = datetime(monday.year, monday.month, monday.day, 8) + timedelta(days=6)
    assert got == [sunday, sunday + timedelta(days=1)]


def test_a_time_the_spring_change_skips_is_left_out(tmp_path):
    two_thirty = 6 * 86400 + 2 * 3600 + 1800
    path = write(
        tmp_path,
        f"{two_thirty},4700000,800000,0,0,0,0,0,,,,,",
        "3600,0,0,0,0,0,0,0,,,,,",
    )
    ms, _ = next(demo_people.fixes(path, date(2026, 3, 23)))
    assert local(ms) == datetime(2026, 3, 29, 3, 30)


@pytest.mark.parametrize("today", [date(2026, 12, 21), date(2026, 12, 27)])
def test_the_weeks_end_with_the_current_one(today):
    monday = cars.first_monday(today)
    assert monday == date(2026, 6, 29)
    assert monday + timedelta(weeks=demo_people.WEEKS) == date(2026, 12, 28)


def test_the_file_starts_over_after_its_weeks(tmp_path):
    path = write(tmp_path, "3600,4700000,800000,0,0,0,0,0,,,,,")
    got = [local(ms) for ms, _ in islice(demo_people.fixes(path, date(2026, 6, 29)), 3)]
    assert got == [datetime(2026, 6, 29, 1), datetime(2026, 12, 28, 1), datetime(2027, 6, 28, 1)]
    # A restart goes on after what is stored, in whichever turn that is.
    ms, _ = next(demo_people.fixes(path, date(2026, 6, 29), ms_of(2026, 12, 28, 1)))
    assert local(ms) == datetime(2027, 6, 28, 1)


class Receiver:
    def __init__(self):
        self.up, self.taken = True, []

    def send(self, device, chunk):
        if self.up:
            self.taken += [f["timestamp"] for f in chunk]
        return self.up


def test_history_goes_at_once_and_later_fixes_in_their_time(tmp_path):
    path = write(tmp_path, "60,4700000,800000,0,0,0,0,0,,,,,", "60,0,0,0,0,0,0,0,,,,,")
    feed = cars.Feed({}, demo_people.fixes(path, date(2026, 6, 29)))
    km = Receiver()
    first = ms_of(2026, 6, 29, 0, 1)
    assert feed.flush(km, first) == 1
    assert feed.flush(km, first + 59_999) == 0
    km.up = False
    assert feed.flush(km, first + 60_000) == 0
    km.up = True
    assert feed.flush(km, first + 60_000) == 1
    assert km.taken == [first, first + 60_000]


class Setup:
    """A KalaMaps whose pruner front follows the jump check over the progress reads."""

    def __init__(self, fronts):
        self.fronts, self.calls = list(fronts), []

    def call(self, method, path, body=None, ok=()):
        self.calls.append(path)
        if path == "/api/status/progress":
            front = self.fronts.pop(0)
            other = {"serverId": "other", "deviceId": 3, "prunedTo": "2027-01-01T00:00:00.000Z"}
            rows = [{"serverId": "osmand", "deviceId": 3, "prunedTo": front}]
            return {"devices": [other, *rows]}
        if path == "/api/jobs":
            return {"job": {"id": 5}}
        if path == "/api/jobs/5":
            return {"job": {"status": "done"}}


@pytest.mark.parametrize("sent", [True, False])  # False: an earlier start sent the history
def test_the_backfill_waits_for_the_pruner_to_reach_the_newest_fix(monkeypatch, sent):
    monkeypatch.setattr(cars.time, "sleep", lambda s: None)
    device = {"id": 3, "serverId": "osmand", "lastFixtime": "2026-07-01T12:00:00.000Z"}
    feed = cars.Feed(device, iter([(0, {})]))
    feed.sent_ms = cars.iso_ms(device["lastFixtime"]) if sent else 0
    km = Setup([None, "2026-06-30T00:00:00.000Z", "2026-07-01T11:50:00.000Z"])
    cars.finish_setup(km, {"early": device}, {"early": feed}, True)
    assert km.calls == [
        *["/api/status/progress"] * 3,
        "/api/jobs",
        "/api/jobs/5",
        "/api/devices/3/processing",
    ]


class Places:
    def __init__(self, places):
        self.places, self.sent = places, []

    def call(self, method, path, body=None, ok=()):
        if method == "GET":
            return {"places": self.places}
        self.sent.append((method, path, body["name"]))


@pytest.mark.parametrize("add", [True, False])  # False: a later start
def test_places_are_named_after_the_person_and_only_plain_names_change(add):
    early, office = cars.PEOPLE[:2]
    plain = {"id": 4, "name": "Home", "lat": early.home[0], "lon": early.home[1]}
    own = {"id": 5, "name": "Depot", "lat": early.work[0], "lon": early.work[1]}
    elsewhere = {"id": 6, "name": "Home", "lat": 0.0, "lon": 0.0}
    km = Places([plain, own, elsewhere])
    cars.name_places(km, add)
    assert km.sent[0] == ("PUT", "/api/places/4", "Home · Early shift")
    added = [name for method, _, name in km.sent[1:] if method == "POST"]
    assert len(added) == len(km.sent) - 1
    if add:
        assert f"Work · {office.name}" in added
        assert "Home · Early shift" not in added and "Work · Early shift" not in added
    else:
        assert not added


def test_decimal_seconds_reach_the_id(tmp_path):
    path = write(
        tmp_path,
        "60.25,4700000,800000,0,0,0,0,1,,,,,",
        "0.1,1,0,0,0,0,0,1,,,,,",
        "0,1,0,0,0,0,0,1,,,,,",
        "0.2,1,0,0,0,0,0,1,,,,,",
        "2,1,0,0,0,0,0,1,,,,,",
        "0,1,0,0,0,0,0,1,,,,,",
    )
    ids = [ms for ms, _ in islice(demo_people.fixes(path, date(2026, 3, 2)), 6)]
    assert ids[0] == ms_of(2026, 3, 2, 0, 1) + 250
    # Of one time: the end of the second when it is free, else the next millisecond.
    assert [ms - ids[0] for ms in ids] == [0, 100, 101, 300, 2300, 3291]


class Busy:
    """KalaMaps with a database that fails the first request of each kind."""

    def __init__(self, job="done"):
        self.job, self.asked, self.switched = job, [], 0

    def call(self, method, path, body=None, ok=()):
        if method == "PUT":
            self.switched += 1
            return None
        if method == "POST":
            return {"job": {"id": 7}}
        self.asked.append(path)
        if self.asked.count(path) == 1:
            raise RuntimeError(f"{method} {path}: 500")
        if path == "/api/jobs/7":
            return {"job": {"status": self.job}}
        return {"devices": [{"serverId": "s", "deviceId": 1, "prunedTo": "2026-03-02T00:00:00Z"}]}


@pytest.mark.parametrize("job", ["done", "failed"])
def test_a_failed_request_is_asked_again_and_a_failed_job_is_an_error(monkeypatch, job):
    monkeypatch.setattr(cars.time, "sleep", lambda s: None)
    device = {"serverId": "s", "id": 1}
    feed = cars.Feed(device, iter([(0, {})]))
    feed.sent_ms = ms_of(2026, 3, 2, 1)
    km = Busy(job)
    if job == "done":
        cars.finish_setup(km, {"early": device}, {"early": feed}, True)
    else:
        with pytest.raises(RuntimeError, match="failed"):
            cars.finish_setup(km, {"early": device}, {"early": feed}, True)
    assert len(km.asked) == 4
    assert km.switched == (job == "done")


def test_the_webservice_names_the_same_people():
    ts = (ROOT / "kalaMaps_webservice/src/lib/shared/demo.ts").read_text()
    named = re.findall(r"\{ key: '(\w+)', name: '([^']+)' \}", ts)
    assert named == [(p.key, p.name) for p in demo_people.PEOPLE]


def test_the_webservice_frames_their_homes_and_works():
    ts = (ROOT / "kalaMaps_webservice/src/lib/shared/demo.ts").read_text()
    block = re.search(r"DEMO_BOUNDS[^=]*= \[(.*?)\n\];", ts, re.S)[1]
    west, south, east, north = map(float, re.findall(r"\d+\.\d+", block))
    spots = [spot for p in demo_people.PEOPLE for _, _, spot in demo_people.spots(p)]
    lats, lons = zip(*spots)
    assert (west, south, east, north) == (min(lons), min(lats), max(lons), max(lats))


def test_a_loop_follows_itself_from_the_epoch_on(tmp_path):
    path = write(tmp_path, "0,4700000,800000,30,0,0,0,1,,,,,", "40,100,0,0,0,0,0,0,,,,,")
    rounds = demo_people.loop_fixes(path, 0, 199_999, length=100_000)
    got = [(ms, p["coords"]["latitude"]) for ms, p in islice(rounds, 4)]
    assert got == [(200_000, 47.0), (240_000, 47.001), (300_000, 47.0), (340_000, 47.001)]
    # a shifted taxi drives the same rounds that much later
    later = demo_people.loop_fixes(path, 7, 199_999, length=100_000)
    assert [ms for ms, _ in islice(later, 3)] == [207_000, 247_000, 307_000]


def test_the_webservice_names_the_same_taxis_and_loop():
    ts = (ROOT / "kalaMaps_webservice/src/lib/shared/demo.ts").read_text()
    named = re.findall(r"\{ key: '(\w+)', name: '([^']+)', shiftS: (\d+) \}", ts)
    assert named == [(p.key, p.name, str(p.shift_s)) for p in demo_people.TAXIS]
    assert int(re.search(r"DEMO_LOOP_MS = ([\d_]+)", ts)[1]) == demo_people.LOOP_MS


def test_the_loop_in_the_repository_is_as_long_as_said():
    rows = list(demo_people.read_rows(demo_people.DATA / f"{demo_people.TAXI_LOOP}.csv.gz"))
    times = [t for t, *_ in rows]
    assert times[0] == 0 and times == sorted(set(times))
    # its last row is followed by the first of the next round without a gap or a jump
    assert 0 < demo_people.LOOP_MS - times[-1] < 75_000
    assert demo_people.metres(rows[0][1:3], rows[-1][1:3]) < 30


def row(s, lat, speed, ignition=1):
    """A row of make_loop's input: time in s, latitude in m from a point."""
    fields = {"speed_kmh": str(speed), "ignition": str(ignition)}
    return s * 1000, 47 + lat / 111_195, 8.0, fields


def test_waits_are_cut_and_ways_are_kept():
    day = [
        row(0, 0, 0, ignition=0),  # in the yard over the day's end
        row(100, 0, 0),  # the engine starts, 60 s before it moves
        row(130, 0, 0),
        row(160, 0, 30),
        row(170, 80, 30),
        row(180, 160, 0),  # a stand, and out of it a way with no reception
        row(230, 160, 0),
        row(300, 900, 30),
        row(310, 980, 0, ignition=0),  # switched off for 690 s
        row(350, 980, 0, ignition=0),
        row(500, 980, 0, ignition=0),
        row(1000, 980, 0),
        row(1010, 1060, 30),
        row(1020, 1060, 0, ignition=0),
    ]
    rows, length = make_loop.loop(day)
    got = [(t // 1000, r["ignition"], r["speed_kmh"]) for t, _, _, r in rows]
    assert got == [
        (0, "1", "0"),  # 20 s of the minute before the car moves
        (20, "1", "30"),
        (30, "1", "30"),
        (40, "1", "0"),  # the stand before the way: 20 s, the way itself as it was
        (60, "1", "0"),
        (130, "1", "30"),
        (140, "0", "0"),  # on again 75 s after off
        (180, "0", "0"),
        (215, "1", "0"),
        (225, "1", "30"),
        (235, "0", "0"),
    ]
    # the yard at the day's end and start: 75 s from off to the next round
    assert length == 310_000


def test_a_taxi_has_one_ring_of_history_and_the_people_their_days():
    monday, today = date(2026, 7, 6), date(2026, 12, 30)
    early, taxi = cars.PEOPLE[0], cars.TAXIS[1]
    now = ms_of(2026, 12, 30, 12)
    assert cars.history_from(early, monday, now, 182) == ms_of(2026, 7, 6) - 1
    assert cars.history_from(taxi, monday, now, 182) == now - demo_people.TAXI_RING_MS
    assert cars.history_from(taxi, monday, now, 1) == ms_of(today.year, 12, 29) - 1


def test_the_webservice_turns_the_same_rings():
    ts = (ROOT / "kalaMaps_webservice/src/lib/server/demoRing.ts").read_text()
    rounds = int(re.search(r"TAXI_RING: Ring = \{ ms: (\d+) \* DEMO_LOOP_MS", ts)[1])
    assert rounds * demo_people.LOOP_MS == demo_people.TAXI_RING_MS
    days = int(re.search(r"PEOPLE_RING: Ring = \{ ms: (\d+) \* 86_400_000", ts)[1])
    assert days == demo_people.DAYS


def fix(s, north, speed, course=0):
    """A row of make_loop's input: time in s, latitude in m from a point."""
    return (
        *row(s, north, speed)[:3],
        {"speed_kmh": str(speed), "course": str(course), "ignition": "1"},
    )


def places(rows):
    return [(t // 1000, round((lat - 47) * 111_195), r["speed_kmh"]) for t, lat, _, r in rows]


def test_a_first_fix_gone_astray_is_put_back():
    day = [
        fix(0, 0, 0),
        fix(1, 400, 4),  # the first fix after the start, and its way back, against its course
        fix(2, 200, 0),
        fix(3, 80, 6),
        fix(4, 10, 20),
        fix(5, 15, 20),  # at the spot again and off the way the course points
        fix(6, 21, 20),
    ]
    got = places(make_loop.astray(day))
    assert got[:5] == [(0, 0, "0"), (1, 0, "0"), (2, 0, "0"), (3, 0, "0"), (4, 10, "20")]
    # a car that leaves at once and does not come back has driven
    gone = [fix(0, 0, 0), fix(1, 400, 4), fix(2, 405, 20), fix(3, 411, 20)]
    assert make_loop.astray(gone) == gone


def test_a_place_held_on_the_way_becomes_a_way_without_reception():
    day = [
        fix(0, 0, 72),
        fix(1, 20, 72),
        *(fix(s, 20, 0) for s in range(2, 12)),  # held, the car 20 m/s under way
        fix(12, 200, 72),
    ]
    got = places(make_loop.held(day))
    # 180 m at 20 m/s: the rows of the last 9 s are of the way, the first at the place stays
    assert [t for t, _, _ in got] == [0, 1, 2, 3, 12]
    assert not any(make_loop.jump(make_loop.held(day), i) for i in range(1, len(got)))


def test_a_jump_on_the_way_is_evened_out():
    day = [fix(s, 20 * s + (40 if s >= 6 else 0), 72) for s in range(12)]
    got = make_loop.even(day)
    assert [r[1:3] for r in (got[0], got[-1])] == [r[1:3] for r in (day[0], day[-1])]
    assert not any(make_loop.jump(got, i) for i in range(1, len(got)))


def test_the_loop_in_the_repository_has_no_jump():
    rows = list(demo_people.read_rows(demo_people.DATA / f"{demo_people.TAXI_LOOP}.csv.gz"))
    # the seam included
    ring = rows + [(t + demo_people.LOOP_MS, *rest) for t, *rest in rows[:20]]
    assert not [i for i in range(1, len(ring)) if make_loop.jump(ring, i)]


class Users:
    """Settings > Users as the feeder sees it: the page's data and its form actions."""

    def __init__(self, users):
        self.users, self.posted = users, []

    def call(self, method, path, body=None, ok=()):
        assert (method, path) == ("GET", "/settings/users/__data.json")
        values = []

        def flat(value):
            at = len(values)
            values.append(None)
            if isinstance(value, dict):
                values[at] = {k: flat(v) for k, v in value.items()}
            elif isinstance(value, list):
                values[at] = [flat(v) for v in value]
            else:
                values[at] = value
            return at

        flat({"users": self.users})
        return {"type": "data", "nodes": [None, {"type": "data", "data": values}]}

    def request(self, method, path, body=None, form=None):
        assert method == "POST" and path.endswith("?/save")
        user = path.removeprefix("/settings/users/").removesuffix("?/save")
        self.posted.append((user, form))
        return 200, {}, b""


def account(**fields):
    return {
        "id": 4,
        "username": "demo",
        "isAdmin": False,
        "disabled": False,
        "expiresAt": None,
        "readonly": True,
        "deviceKeys": ["osmand:1", "osmand:2"],
        **fields,
    }


OWN = {"early": {"serverId": "osmand", "id": 2}, "office": {"serverId": "osmand", "id": 1}}


def test_a_missing_visitor_is_made_without_rights_and_with_the_demo_devices():
    km = Users([account(id=1, username="boss", isAdmin=True)])
    assert cars.keep_visitor(km, "demo", "kalamaps-demo", OWN, reset=False)
    ((user, form),) = km.posted
    assert user == "new" and form["username"] == "demo" and form["active"] == "on"
    assert "isAdmin" not in form and "passwordChange" not in form
    assert form["devices"] == "on" and form["deviceIds"] == ["osmand:1", "osmand:2"]


def test_a_visitor_as_wanted_is_left_alone():
    km = Users([account()])
    assert not cars.keep_visitor(km, "demo", "kalamaps-demo", OWN, reset=False)
    assert km.posted == []


@pytest.mark.parametrize(
    "fields, sent",
    [
        ({"isAdmin": True}, {"name", "active", "password"}),
        ({"disabled": True}, {"name", "active", "password"}),
        ({"readonly": False}, {"name", "active", "password"}),
        ({"deviceKeys": ["osmand:1", "osmand:2", "osmand:9"]}, {"devices", "deviceIds"}),
    ],
)
def test_rights_the_visitor_should_not_have_are_taken_back(fields, sent):
    km = Users([account(**fields)])
    cars.keep_visitor(km, "demo", "kalamaps-demo", OWN, reset=False)
    assert [(user, set(form)) for user, form in km.posted] == [("4", sent)]


def test_the_visitor_never_shares_the_administrators_name():
    env = {"DEMO_VISITOR": "demo", "DEMO_VISITOR_PASSWORD": "kalamaps-demo", "DEMO_USER": "demo"}
    km = Users([])
    with pytest.raises(RuntimeError):
        cars.open_to_public(km, OWN, env)
    assert km.posted == []


def test_the_plain_demo_makes_no_account():
    cars.open_to_public(None, OWN, {"DEMO_USER": "demo"})
