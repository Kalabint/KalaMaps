"""The demo data's file (demo_import.py): what the import's parser reads back from it."""

import gzip
import io
import os
import sys
from datetime import date, datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import demo_import  # noqa: E402
import track_parse  # noqa: E402

HEADER = (
    "s,lat,lon,speed_kmh,course,altitude_m,accuracy_m,ignition,rpm,throttle,load,coolant_c,volt"
)
people = demo_import._people()


def zurich_ms(*wall):
    return int(datetime(*wall, tzinfo=people.TZ).timestamp() * 1000)


def files(tmp_path, monkeypatch, *rows):
    with gzip.open(tmp_path / "early.csv.gz", "wt") as f:
        f.write("\n".join((HEADER, *rows)) + "\n")
    monkeypatch.setattr(people, "DATA", tmp_path)


def parsed(fixes, now_ms):
    blob, size, _sha = demo_import.gpx(fixes)
    assert size == len(gzip.decompress(blob))
    return track_parse.parse(io.BytesIO(gzip.decompress(blob)), now_ms)


def test_what_the_phones_send_arrives_under_the_same_names(tmp_path, monkeypatch):
    files(
        tmp_path,
        monkeypatch,
        "60,4700000,800000,36,90,500,4,1,900,12,20,80,14.1",
        "0,1,0,,,,0,0,,,,,",
    )
    monday = date(2026, 3, 2)
    fixes = list(zip(range(2), people.fixes(tmp_path / "early.csv.gz", monday)))
    track = parsed((f for _, f in fixes), zurich_ms(2026, 3, 3))
    first, second = track.fixes(0, 2)
    ms, lat, lon, speed, course, altitude, accuracy, derived, extras = first
    assert (ms, lat, lon) == (zurich_ms(2026, 3, 2, 0, 1), 47.0, 8.0)
    assert round(speed, 2) == 19.44  # 36 km/h in knots
    assert (course, altitude, accuracy, derived) == (90, 500, 4, False)
    assert extras == {
        "io36": 900,
        "io41": 12,
        "io31": 20,
        "io32": 80,
        "power": 14.1,
        "ignition": True,
        "motion": True,
    }
    # a further fix of the same second keeps a millisecond of its own
    assert second[0] == ms + 991
    assert second[7] is True  # no speed in the file: derived, as for any import
    assert second[8] == {"ignition": False}


def test_ten_weeks_up_to_now(tmp_path, monkeypatch):
    now = zurich_ms(2026, 12, 30, 12)
    monday = people.first_monday(date(2026, 12, 30))
    rows, at = [], 0
    for wall in (
        (2026, 10, 20, 23, 59),  # a day too early
        (2026, 10, 21, 0, 0),
        (2026, 12, 30, 12, 0),
        (2026, 12, 30, 12, 1),  # still to come
    ):
        since = int(
            (datetime(*wall) - datetime.combine(monday, datetime.min.time())).total_seconds()
        )
        rows.append(f"{since - at},0,0,0,0,0,0,0,,,,,")
        at = since
    files(tmp_path, monkeypatch, *rows)
    got = [ms for ms, _ in demo_import.recent(people, "early", now)]
    assert got == [zurich_ms(2026, 10, 21), now]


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
