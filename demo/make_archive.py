"""Makes archive.xz (demo_archive.py): people files -> throwaway database -> the pruner's own
backfill -> file. To be run again after a change of the thinning rules (demo/README.md).

    KM_DB=kmi_demo POSTGRES_HOST=... python demo/make_archive.py

The database (POSTGRES_HOST, _PORT, _USER, _PASSWORD, KM_DB) must be empty: it gets the
schema, the people's devices with their last demo_archive.WEEKS weeks and one with three of
the taxis' days, and is left as it is.
"""

import io
import json
import os
import re
import sys
from datetime import date, datetime, timedelta, timezone
from itertools import takewhile
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "loader"), str(ROOT / "pruner")]
# The data ends where it ends: the pruner need not hold its newest minutes back.
os.environ["KM_PRUNER_IDLE_S"] = "0"

import demo_archive  # noqa: E402
import demo_people  # noqa: E402
import track_import  # noqa: E402
import track_parse  # noqa: E402

import loader  # noqa: E402
import pruner  # noqa: E402

SID = "osmand"
# A Monday from which WEEKS weeks see no change of summer time: the local clock of the
# file and the pruner's run are then the same span apart throughout.
MONDAY = date(2026, 5, 4)


def gpx(fixes):
    """A GPX as KalaMaps' own export writes it (attributes under their stored names), of
    (epoch ms, location) as the demo's phones send them, so that the import's parser makes
    of them what an import would (a speed the files lack among it)."""
    out = ['<?xml version="1.0" encoding="UTF-8"?>\n']
    out.append('<gpx version="1.1" creator="KalaMaps"><trk><trkseg>\n')
    out.extend(_point(ms, p) for ms, p in fixes)
    out.append("</trkseg></trk></gpx>\n")
    return "".join(out).encode()


def _point(ms, p):
    c = p["coords"]
    at = datetime.fromtimestamp(ms // 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    tags = [f"<time>{at}.{ms % 1000:03d}Z</time>"]
    for key, tag in (
        ("altitude", "ele"),
        ("speed", "speed"),  # m/s
        ("heading", "course"),
        ("accuracy", "accuracy"),
    ):
        if key in c:
            tags.append(f"<{tag}>{c[key]}</{tag}>")
    extras = dict(p["extras"])
    if "is_moving" in p:
        extras["motion"] = p["is_moving"]
    named = "".join(
        f"<{name}>{escape(json.dumps(value))}</{name}>" for name, value in extras.items()
    )
    if named:
        tags.append(f"<extensions>{named}</extensions>")
    return f'<trkpt lat="{c["latitude"]:.5f}" lon="{c["longitude"]:.5f}">{"".join(tags)}</trkpt>\n'


def midnight_ms(day):
    return int(datetime(day.year, day.month, day.day, tzinfo=demo_people.TZ).timestamp() * 1000)


def taxi_days(monday, days):
    """The taxis' day, unshifted, laid on each of `days` days from `monday` on."""
    since = midnight_ms(monday)
    end = since + days * demo_people.DAY_MS + taxi_start()
    return takewhile(
        lambda f: f[0] < end, demo_people.stream(demo_people.TAXIS[0], monday, since - 1)
    )


def taxi_start():
    """When the taxis' day begins, in ms after midnight."""
    path = demo_people.DATA / f"{demo_people.TAXI_DAY}.csv.gz"
    return next(demo_people.read_times(path))[0] % demo_people.DAY_MS


def recent(key, monday):
    """The person's fixes of the files' last WEEKS weeks, laid to begin on `monday`."""
    weeks = timedelta(weeks=demo_archive.WEEKS)
    start = monday - timedelta(weeks=demo_people.WEEKS - demo_archive.WEEKS)
    end = midnight_ms(monday + weeks)
    fixes = demo_people.fixes(
        demo_people.DATA / f"{key}.csv.gz", start, after_ms=midnight_ms(monday) - 1
    )
    return takewhile(lambda f: f[0] < end, fixes)


def schema(km):
    web = (ROOT / "kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts").read_text()
    with km.cursor() as cur:
        cur.execute("CREATE EXTENSION IF NOT EXISTS postgis")
        cur.execute(re.search(r"const SCHEMA_SQL = `(.*?)\n`;", web, re.S)[1])
    km.commit()
    loader.bootstrap(km)
    pruner.bootstrap(km)


def load(km, device, key):
    """One device's raw positions, as an import writes and checks them."""
    taxi = key == demo_people.TAXI_DAY
    stream = io.BytesIO(gpx(taxi_days(MONDAY, 3) if taxi else recent(key, MONDAY)))
    track = track_parse.parse(stream, midnight_ms(MONDAY + timedelta(weeks=demo_archive.WEEKS)))
    with km.cursor() as cur:
        cur.execute(
            "INSERT INTO km_devices (server_id, device_id, name, unique_id, source) "
            "VALUES (%s, %s, %s, %s, 'import')",
            (SID, device, key, f"demo:{key}"),
        )
    km.commit()
    for at in range(0, len(track), track_import.BATCH):
        track_import._insert(km, SID, device, 0, track.fixes(at, at + track_import.BATCH))
    first, last = (track.fixes(i, i + 1)[0][0] / 1000 for i in (0, len(track) - 1))
    loader._despike_pending_blocks(
        km,
        SID,
        device,
        datetime.fromtimestamp(first, timezone.utc),
        datetime.fromtimestamp(last + 1, timezone.utc),
    )
    loader.update_despiked_frontier(km, SID, device)
    print(f"{key}: {len(track)} positions", flush=True)


def prune(km, devices, end_s):
    params = {"server_id": SID, "device_ids": devices}
    with km.cursor() as cur:
        cur.execute(
            "INSERT INTO km_jobs (kind, params, status) "
            "VALUES ('pruner.backfill', %s::jsonb, 'running') RETURNING id",
            (json.dumps(params),),
        )
        job = cur.fetchone()[0]
    km.commit()
    status, result = pruner.run_backfill(km, job, params, pruner.load_tiers(km), end_s + 86_400)
    if status != "done":
        raise RuntimeError(f"backfill {status}: {result}")


def columns(rows, monday_ms):
    """km_pruned rows of one device and week as the file holds them."""
    out = {name: [] for name in demo_archive.COLUMNS}
    before = {"t": 0, "lon": 0, "lat": 0}
    for ms, lon, lat, speed, course, altitude, accuracy, attributes, d, t, n, idsum, notes in rows:
        ms = int(ms)
        for name, value in (("t", ms - monday_ms), ("lon", lon), ("lat", lat)):
            value = value if name == "t" else round(value * 1e5)
            out[name].append(str(value - before[name]))
            before[name] = value
        for name, value in (
            ("speed", speed),
            ("course", course),
            ("altitude", altitude),
            ("accuracy", accuracy),
        ):
            out[name].append("" if value is None else repr(value).removesuffix(".0"))
        attributes = re.sub(r'"import":"f\d+",?', "", attributes).replace(",}", "}")
        out["attributes"].append(attributes)
        out["d_log2"].append(str(d))
        out["t_log2"].append("" if t is None else str(t))
        out["claimed"].append("" if n is None else str(n))
        out["idsum"].append("" if idsum is None else str(-int(idsum) - (n or 0) * ms))
        out["notes"].append(notes or "")
    return out


def pruned(km, device, since_ms, until_ms):
    """The device's km_pruned rows of [since_ms, until_ms), as columns() reads them."""
    with km.cursor() as cur:
        cur.execute(
            """SELECT (extract(epoch FROM fixtime) * 1000)::bigint, ST_X(geom), ST_Y(geom),
                      speed, course, altitude, accuracy, attributes, d_log2, t_log2,
                      skipped_points, skipped_idsum, att_compressed::text
                 FROM km_pruned WHERE server_id = %s AND deviceid = %s
                  AND fixtime >= to_timestamp(%s) AT TIME ZONE 'UTC'
                  AND fixtime < to_timestamp(%s) AT TIME ZONE 'UTC'
                ORDER BY fixtime, id""",
            (SID, device, since_ms / 1000, until_ms / 1000),
        )
        rows = cur.fetchall()
    km.commit()
    return rows


def blocks(km, devices):
    """(key, week, columns) of the archive, the newest week first. The taxis' one day goes
    with the newest week: the middle one of the three, pruned with a day on either side, so
    that it joins itself as the pruner leaves a day joined to the next."""
    monday_ms = midnight_ms(MONDAY)
    week_ms = demo_archive.WEEK_MS
    ids = {key: device for device, key in devices.items()}
    midnight = midnight_ms(MONDAY + timedelta(days=1))
    since = midnight + taxi_start()
    taxi = demo_people.TAXI_DAY
    day = pruned(km, ids.pop(taxi), since, since + demo_people.DAY_MS)
    yield taxi, demo_archive.WEEKS - 1, columns(day, midnight)
    for week in reversed(range(demo_archive.WEEKS)):
        for key, device in ids.items():
            since = monday_ms + week * week_ms
            if rows := pruned(km, device, since, since + week_ms):
                yield key, week, columns(rows, monday_ms)


def main():
    km = loader.connect()
    schema(km)
    with km.cursor() as cur:
        cur.execute("SELECT EXISTS (SELECT 1 FROM km_devices)")
        if cur.fetchone()[0]:
            raise SystemExit("this database has devices: give an empty one")
    km.commit()
    loader.use_despike_config(loader.snapshot_settings(km)["despike"])
    everyone = [*(p.key for p in demo_people.PEOPLE), demo_people.TAXI_DAY]
    devices = dict(enumerate(everyone, 1))
    for device, key in devices.items():
        load(km, device, key)
    prune(km, list(devices), midnight_ms(MONDAY + timedelta(weeks=demo_archive.WEEKS)) / 1000)
    demo_archive.write(demo_archive.FILE, blocks(km, devices))
    print(f"{demo_archive.FILE.name}: {demo_archive.FILE.stat().st_size} bytes")


if __name__ == "__main__":
    main()
