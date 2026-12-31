"""The demo's four simulated people, their places and their weeks on the calendar, and the
two taxis with their loop.

people/*.csv.gz holds 26 weeks of each person, in local time, and the taxis' loop. The demo stack (cars.py) and
make_archive.py lay them on the calendar with this; the loader's "demo data" takes the
people, their places and the time zone from here.
"""

import csv
import gzip
import math
from datetime import datetime, timedelta
from itertools import chain, count, groupby, pairwise
from operator import itemgetter
from pathlib import Path
from typing import NamedTuple
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Zurich")
DATA = Path(__file__).with_name("people")
WEEKS = 26  # length of each file
DAYS = 7 * WEEKS
# The names under which KalaMaps reads a Teltonika with OBD (webservice, engineAttrs.ts).
ATTRIBUTES = (
    ("rpm", "io36", int),
    ("throttle", "io41", int),
    ("load", "io31", int),
    ("coolant_c", "io32", int),
    ("volt", "power", float),
)


class Person(NamedTuple):
    key: str  # the file, and part of the device's identifier
    name: str
    home: tuple  # (lat, lon), where the person rests at night
    work: tuple | None
    shift_s: int = 0  # a taxi: how much later than the other it drives the loop


PEOPLE = [
    Person("early", "Early shift", (47.54793, 8.89406), (47.54973, 8.90946)),
    Person("office40", "Office", (47.58651, 8.82716), (47.51092, 8.75118)),
    Person("apprentice", "Apprentice", (47.54103, 8.84935), (47.55671, 8.87579)),
    Person("retired", "Retired", (47.54296, 8.84852), None),
]


# On the road day and night, without places of their own: both drive TAXI_LOOP, a simulated
# day of a taxi with its waits cut short (make_loop.py), round after round without a gap. It
# knows no calendar: a taxi is at the time since the epoch, less its shift, modulo LOOP_MS.
TAXI_LOOP = "taxi"
LOOP_MS = 39_890_570
# The taxis' history, and the ring the web service moves it round in (demoRing.ts): six
# rounds, not quite three days.
TAXI_RING_MS = 6 * LOOP_MS
# The second taxi's shift leaves both standing at the same time 1.9 % of the time, never over
# 22 s (one alone stands 17.4 %). make_loop.py searches it in steps of 1 s; a shift within
# a few seconds of its best holds as well.
TAXIS = [
    Person("taxi1", "Taxi 1", None, None),
    Person("taxi2", "Taxi 2", None, None, 11_315),
]


# ── the files on the calendar ─────────────────────────────────────────────────


def first_monday(today):
    """The Monday from which the files' weeks end with the week of `today`."""
    return today - timedelta(days=today.weekday() + 7 * (WEEKS - 1))


def read_rows(path):
    """(milliseconds of the local clock since the Monday, lat, lon, row) of one file."""
    ms = lat = lon = 0
    with gzip.open(path, "rt", newline="") as f:
        for r in csv.DictReader(f):
            # These three are differences to the row before.
            # Seconds, whole or with decimals: summed in milliseconds, so nothing drifts.
            ms += round(float(r["s"]) * 1000)
            lat, lon = lat + int(r["lat"]), lon + int(r["lon"])
            yield ms, lat / 1e5, lon / 1e5, r


def read_times(path):
    """The rows of one file by their time: (ms, rows, ms to the next time)."""
    groups = ((ms, list(rows)) for ms, rows in groupby(read_rows(path), key=itemgetter(0)))
    for (ms, rows), (after, _) in pairwise(chain(groups, [(math.inf, [])])):
        yield ms, rows, after - ms


def location(ms, lat, lon, r):
    """The row as the phone app's JSON body spells it; an empty field is left out."""
    coords = {"latitude": lat, "longitude": lon}
    if r["speed_kmh"]:
        coords["speed"] = round(float(r["speed_kmh"]) / 3.6, 3)  # m/s
    if r["course"]:
        coords["heading"] = int(r["course"])
    if r["altitude_m"]:
        coords["altitude"] = int(r["altitude_m"])
    if float(r["accuracy_m"] or 0) > 0:  # 0: the tracker reports none
        coords["accuracy"] = float(r["accuracy_m"])
    extras = {name: kind(r[column]) for column, name, kind in ATTRIBUTES if r[column]}
    if r["ignition"]:
        extras["ignition"] = r["ignition"] == "1"
    out = {"timestamp": ms, "coords": coords, "extras": extras}
    if "speed" in coords:
        out["is_moving"] = coords["speed"] > 0.5
    return out


def stream(person, monday, after_ms=0):
    """fixes() of a person's file, or of a taxi's loop, which knows no Monday."""
    if person in TAXIS:
        return loop_fixes(DATA / f"{TAXI_LOOP}.csv.gz", person.shift_s, after_ms)
    return fixes(DATA / f"{person.key}.csv.gz", monday, after_ms)


def loop_fixes(path, shift_s, after_ms, length=LOOP_MS):
    """(epoch ms, location) of the loop newer than `after_ms`, oldest first, without end.
    A row's `s` counts from the start of its round, below `length`."""
    rows = list(read_rows(path))
    shift = shift_s * 1000
    for turn in count((after_ms - shift) // length):
        start = turn * length + shift
        for t, lat, lon, row in rows:
            if start + t > after_ms:
                yield start + t, location(start + t, lat, lon, row)


def fixes(path, monday, after_ms=0):
    """(epoch ms, location) newer than `after_ms`, oldest first, without end.

    After the last week the file starts over, 26 weeks later. The local clock is kept
    over the changes of summer time: a time the spring change skips is left out.
    """
    midnight = datetime(monday.year, monday.month, monday.day)
    for turn in count():
        start = midnight + timedelta(days=turn * DAYS)
        if (start + timedelta(days=DAYS + 1)).replace(tzinfo=TZ).timestamp() * 1000 <= after_ms:
            continue
        for since, rows, room in read_times(path):
            seconds, part = divmod(since, 1000)
            wall = start + timedelta(seconds=seconds)
            epoch = wall.replace(tzinfo=TZ).timestamp()
            if datetime.fromtimestamp(epoch, TZ).replace(tzinfo=None) != wall:
                continue
            for nth, (_, lat, lon, row) in enumerate(rows):
                # The id is the millisecond, so fixes of one time need one each. Files that cut
                # the time to the second hold a further fix almost a second on: it goes to the
                # end of that second, unless the next time comes sooner.
                extra = (990 + nth if room >= 1000 else nth) if nth else 0
                ms = int(epoch) * 1000 + part + extra
                if ms > after_ms:
                    yield ms, location(ms, lat, lon, row)


def metres(a, b):
    """Distance between two (lat, lon) close to each other."""
    k = math.cos(math.radians(a[0]))
    return math.hypot(b[0] - a[0], (b[1] - a[1]) * k) * 111_195


def spots(person):
    """(kind, the place's name, (lat, lon)) of where the person rests and works."""
    for kind, spot in (("Home", person.home), ("Work", person.work)):
        if spot:
            yield kind, f"{kind} · {person.name}", spot
