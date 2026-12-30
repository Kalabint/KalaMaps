"""The demo data of an empty KalaMaps (webservice lib/server/demo.ts): what the loader does
for its four made-up people.

The webservice adds their devices (source 'import') and one km_file_import row each, of
kind 'demo' and without a file. The import's worker makes the file here, from the demo
stack's own data (demo/demo_people.py), and loads it like any other.
"""

import gzip
import hashlib
import io
import json
import sys
from datetime import datetime, timedelta, timezone
from itertools import takewhile
from pathlib import Path
from xml.sax.saxutils import escape

import psycopg2

DAYS = 70  # ten weeks, ending now
PLACE_RADIUS_M = 300  # the webservice's default (utils/places.ts)
# In the image beside this file, in a checkout beside the loader's folder.
_DIRS = (Path(__file__).with_name("demo"), Path(__file__).resolve().parents[1] / "demo")


def _people():
    """demo/demo_people.py; imported when first needed, so a loader without it still runs."""
    for d in _DIRS:
        if (d / "demo_people.py").exists() and str(d) not in sys.path:
            sys.path.append(str(d))
    import demo_people

    return demo_people


def key_of(cur, server_id, device):
    """The person's key when the device is one of the demo's, else None."""
    cur.execute(
        "SELECT substr(unique_id, 6) FROM km_devices WHERE server_id = %s AND device_id = %s "
        "AND source = 'import' AND unique_id LIKE 'demo:%%'",
        (server_id, device),
    )
    row = cur.fetchone()
    return row and row[0]


def gpx(fixes):
    """A gzipped GPX as KalaMaps' own export writes it (attributes under their stored names),
    of (epoch ms, location) as the demo's phones send them. Returns (gzip, size, sha256)."""
    out = io.BytesIO()
    digest, size = hashlib.sha256(), 0
    with gzip.GzipFile(fileobj=out, mode="wb", compresslevel=6, mtime=0) as z:

        def write(text):
            nonlocal size
            data = text.encode()
            digest.update(data)
            size += len(data)
            z.write(data)

        write('<?xml version="1.0" encoding="UTF-8"?>\n')
        write('<gpx version="1.1" creator="KalaMaps"><trk><trkseg>\n')
        for ms, p in fixes:
            write(_point(ms, p))
        write("</trkseg></trk></gpx>\n")
    return out.getvalue(), size, digest.hexdigest()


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


def recent(people, key, now_ms):
    """The person's fixes of the last DAYS days, up to now."""
    today = datetime.fromtimestamp(now_ms / 1000, people.TZ).date()
    since = today - timedelta(days=DAYS)
    since_ms = int(
        datetime(since.year, since.month, since.day, tzinfo=people.TZ).timestamp() * 1000
    )
    fixes = people.fixes(
        people.DATA / f"{key}.csv.gz", people.first_monday(today), after_ms=since_ms - 1
    )
    return takewhile(lambda f: f[0] <= now_ms, fixes)


def make_file(km, file_id, server_id, device, now_ms):
    """Makes the row's file, stores it and names the person's places for who asked. Returns
    the gzip."""
    people = _people()
    with km.cursor() as cur:
        key = key_of(cur, server_id, device)
    km.commit()
    person = next(p for p in people.PEOPLE if p.key == key)
    blob, size, sha256 = gpx(recent(people, key, now_ms))
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_file_import SET file = %s, size = %s, stored_size = %s, sha256 = %s, "
            "kind = 'gpx', updated_at = now() WHERE id = %s RETURNING uploaded_by",
            (psycopg2.Binary(blob), size, len(blob), sha256, file_id),
        )
        row = cur.fetchone()
        if row and row[0] is not None:
            _add_places(cur, people, person, row[0])
    km.commit()
    return blob


def _add_places(cur, people, person, user_id):
    """Home and Work, where the user has no place yet."""
    for kind, name, (lat, lon) in people.spots(person):
        cur.execute("SELECT lat, lon FROM km_user_places WHERE user_id = %s", (user_id,))
        if any(people.metres((lat, lon), there) < 150 for there in cur.fetchall()):
            continue
        cur.execute(
            "INSERT INTO km_user_places (user_id, name, icon, lat, lon, radius_m) "
            "VALUES (%s, %s, %s, %s, %s, %s)",
            (user_id, name, kind.lower(), lat, lon, PLACE_RADIUS_M),
        )


def queue_backfill(cur, server_id, device):
    """The new device's whole history into the archive, then its speed statistics on: they
    only walk forward, so they start once the archive is complete (pruner.py)."""
    cur.execute(
        "INSERT INTO km_jobs (kind, params) VALUES ('pruner.backfill', %s::jsonb)",
        (json.dumps({"server_id": server_id, "device_ids": [device], "statistics": True}),),
    )


def forget(cur, server_id, device):
    """After a deleted device's positions are gone: a demo device leaves no marker, and its
    places and jobs go with it."""
    cur.execute(
        "DELETE FROM km_deleted_devices WHERE server_id = %s AND device_id = %s "
        "AND unique_id LIKE 'demo:%%' RETURNING substr(unique_id, 6)",
        (server_id, device),
    )
    row = cur.fetchone()
    if row is None:
        return
    cur.execute(
        "DELETE FROM km_jobs WHERE params->>'server_id' = %s "
        "AND (params->>'device_id' = %s OR params->'device_ids' @> to_jsonb(%s::bigint))",
        (server_id, str(device), device),
    )
    people = _people()
    for person in people.PEOPLE:
        if person.key != row[0]:
            continue
        for _kind, _name, spot in people.spots(person):
            cur.execute("DELETE FROM km_user_places WHERE lat = %s AND lon = %s", spot)
