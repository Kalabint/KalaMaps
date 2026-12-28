"""Four simulated people for the demo stack: their past weeks, then live.

Talks to KalaMaps over HTTP only, as an administrator and as their phones would. The fixes
come from people/*.csv.gz (26 weeks each, local time), laid on the calendar so that the
weeks end with the current one, and repeated after that. The Monday they start on is part
of each device's identifier: a restart continues where it stopped, and a fix sent twice
(same id, the epoch millisecond) adds nothing.
"""

import csv
import gzip
import json
import logging
import math
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from itertools import chain, count, groupby, pairwise
from operator import itemgetter
from pathlib import Path
from typing import NamedTuple
from zoneinfo import ZoneInfo

log = logging.getLogger("demo-cars")
TZ = ZoneInfo("Europe/Zurich")
DATA = Path(__file__).with_name("people")
WEEKS = 26  # length of each file
DAYS = 7 * WEEKS
# Above the history, so the rolling window cuts nothing off its front.
WINDOW_DAYS = DAYS + 8
BATCH = 1000  # fixes per upload, well below the receiver's 512 KB
LIVE_EVERY_S = 2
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


PEOPLE = [
    Person("early", "Early shift", (47.54793, 8.89406), (47.54973, 8.90946)),
    Person("office40", "Office", (47.58651, 8.82716), (47.51092, 8.75118)),
    Person("apprentice", "Apprentice", (47.54103, 8.84935), (47.55671, 8.87579)),
    Person("retired", "Retired", (47.54296, 8.84852), None),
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


class Feed:
    """One device's fixes, handed out as their time comes."""

    def __init__(self, device, stream):
        self.device, self.stream = device, stream
        self.next = next(stream)
        self.held = []  # a refused upload, to be sent again
        self.sent_ms = 0

    def due(self, now_ms):
        chunk = []
        while len(chunk) < BATCH and self.next[0] <= now_ms:
            chunk.append(self.next[1])
            self.next = next(self.stream)
        return chunk

    def flush(self, km, now_ms):
        """Uploads the next batch that is due; returns how many fixes the receiver took."""
        chunk = self.held or self.due(now_ms)
        if not chunk:
            return 0
        if not km.send(self.device, chunk):
            self.held = chunk
            return 0
        self.held, self.sent_ms = [], chunk[-1]["timestamp"]
        return len(chunk)


# ── talking to KalaMaps ───────────────────────────────────────────────────────


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class KalaMaps:
    def __init__(self, base):
        self.base = base.rstrip("/")
        self.cookie = None
        self.opener = urllib.request.build_opener(_NoRedirect)

    def request(self, method, path, body=None, form=None):
        """(status, headers, bytes); never raises for an HTTP status."""
        headers = {"Origin": self.base}
        data = None
        if form is not None:
            data = urllib.parse.urlencode(form).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            # Without this SvelteKit answers a form action with JSON instead of the redirect.
            headers["Accept"] = "text/html"
        elif body is not None:
            data = json.dumps(body, separators=(",", ":")).encode()
            headers["Content-Type"] = "application/json"
        if self.cookie:
            headers["Cookie"] = self.cookie
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=60) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def call(self, method, path, body=None, ok=(200, 201, 204)):
        status, _, data = self.request(method, path, body)
        if status not in ok:
            raise RuntimeError(f"{method} {path}: {status} {data[:200]!r}")
        return json.loads(data) if data else None

    def wait_up(self):
        while True:
            try:
                if self.request("GET", "/api/health")[0] == 200:
                    return
            except OSError:
                pass
            time.sleep(3)

    def sign_in(self, user, password):
        """Creates the first account, or signs in with it."""
        for action, form in (
            ("setup", {"username": user, "password": password, "confirm": password}),
            ("login", {"username": user, "password": password}),
        ):
            status, headers, _ = self.request("POST", f"/?/{action}", form=form)
            cookie = headers.get("Set-Cookie")
            if status == 303 and cookie:
                self.cookie = cookie.split(";", 1)[0]
                return
        raise RuntimeError(f"cannot sign in as {user!r}: was the password changed?")

    def send(self, device, locations):
        body = {"device_id": device["uniqueId"], "location": locations}
        for wait in (1, 2, 5, 10, 30, 60, None):
            try:
                status = self.request("POST", "/api/osmand", body)[0]
            except OSError as e:
                status = e
            if status == 200:
                return True
            log.warning("%s: upload refused (%s)", device["name"], status)
            if wait is None:
                return False
            time.sleep(wait)


# ── setting the demo up ───────────────────────────────────────────────────────


def iso_ms(text):
    return (
        int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000) if text else 0
    )


def known_devices(km):
    """{key: device} of the people who have one."""
    out = {}
    for d in km.call("GET", "/api/devices"):
        for p in PEOPLE:
            if (d.get("uniqueId") or "").startswith(f"demo-{p.key}-"):
                out[p.key] = d
    return out


def monday_of(devices, today):
    """The Monday the devices were started on, or today's choice for the first start."""
    for d in devices.values():
        return datetime.strptime(d["uniqueId"].rsplit("-", 1)[1], "%Y%m%d").date()
    return first_monday(today)


def add_people(km, monday):
    """The missing devices. Returns {key: device}."""
    known = known_devices(km)
    missing = [p for p in PEOPLE if p.key not in known]
    if missing:
        # A device takes the window's length when it is added.
        km.call("PUT", "/api/settings/loader.coverage_window_days", {"value": WINDOW_DAYS})
    for p in missing:
        uid = f"demo-{p.key}-{monday:%Y%m%d}"
        km.call("POST", "/api/devices/phone", {"name": p.name, "uniqueId": uid})
    return known_devices(km)


def metres(a, b):
    """Distance between two (lat, lon) close to each other."""
    k = math.cos(math.radians(a[0]))
    return math.hypot(b[0] - a[0], (b[1] - a[1]) * k) * 111_195


def name_places(km, add):
    """Home and Work of everybody, by name; `add` those where the user has no place yet.

    A place there that is called just Home or Work gets the person's name too.
    """
    there = km.call("GET", "/api/places")["places"]
    for person in PEOPLE:
        for kind, spot in (("Home", person.home), ("Work", person.work)):
            if not spot:
                continue
            near = [p for p in there if metres(spot, (p["lat"], p["lon"])) < 150]
            name = f"{kind} · {person.name}"
            for p in near:
                if p["name"] == kind:
                    km.call("PUT", f"/api/places/{p['id']}", {**p, "name": name})
            if add and not near:
                body = {"name": name, "icon": kind.lower(), "lat": spot[0], "lon": spot[1]}
                km.call("POST", "/api/places", body)


def set_up_before(km, devices):
    """Whether an earlier start got as far as switching the statistics on."""
    return all(
        km.call("GET", f"/api/devices/{d['id']}/processing?server={d['serverId']}")["h3"]
        for d in devices.values()
    )


def ask(km, path, logged):
    """A GET repeated until it is answered: a busy database fails one now and then."""
    while True:
        try:
            return km.call("GET", path)
        except (RuntimeError, OSError) as e:
            if path not in logged:
                logged.add(path)
                log.warning("asking again: %s", e)
        time.sleep(5)


def finish_setup(km, devices, feeds, history_long):
    """Let the services take the history in, then switch the statistics on."""
    logged = set()
    if history_long:
        # The loader checks the fixes for GPS jumps and the pruner's front only follows what
        # is checked: a front at the newest fix sent says the check has reached the end.
        # A backfill queued earlier would stop short, and the statistics only walk forward.
        while True:
            rows = ask(km, "/api/status/progress", logged)["devices"]
            front = {(r["serverId"], r["deviceId"]): iso_ms(r["prunedTo"]) for r in rows}
            if all(
                front.get((f.device["serverId"], f.device["id"]), 0)
                >= (f.sent_ms or iso_ms(f.device.get("lastFixtime"))) - 7_200_000
                for f in feeds.values()
            ):
                break
            time.sleep(5)
        # The pruner follows the live edge; older days are loaded by its backfill job.
        job = km.call("POST", "/api/jobs", {"kind": "pruner.backfill"}, ok=(201, 409))
        job_id = (job.get("job") or job.get("existing"))["id"]
        while (state := ask(km, f"/api/jobs/{job_id}", logged)["job"]["status"]) in (
            "queued",
            "running",
        ):
            time.sleep(5)
        if state != "done":
            raise RuntimeError(f"pruner.backfill (job {job_id}): {state}")
        log.info("history pruned")
    for dev in devices.values():
        km.call(
            "PUT",
            f"/api/devices/{dev['id']}/processing",
            {"serverId": dev["serverId"], "h3": True},
        )
    log.info("statistics switched on")


def send_history(km, feed, now_ms):
    total = 0
    while sent := feed.flush(km, now_ms):
        total += sent
    if feed.held:
        raise RuntimeError("the receiver keeps refusing")
    log.info("%s: %d past fixes sent", feed.device["name"], total)


def live(km, feeds):
    while True:
        now = time.time()
        for feed in feeds.values():
            feed.flush(km, int(now * 1000))
        time.sleep(max(0.1, LIVE_EVERY_S - (time.time() - now)))


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    km = KalaMaps(os.environ.get("KALAMAPS_URL", "http://kalamaps_webservice:3000"))
    days = int(os.environ.get("DEMO_DAYS", DAYS))
    km.wait_up()
    km.sign_in(os.environ["DEMO_USER"], os.environ["DEMO_PASSWORD"])
    started = time.time()
    now_ms = int(started * 1000)
    today = datetime.fromtimestamp(started, TZ).date()
    known = known_devices(km)
    monday = monday_of(known, today)
    name_places(km, add=not known)
    if not known:  # later starts leave what the visitor changed
        for key, value in (
            ("webservice.map_center_lat", 47.54),
            ("webservice.map_center_lon", 8.85),
            ("webservice.map_zoom", 10.5),
            ("loader.tick_seconds", 10),
            ("pruner.tick_seconds", 10),
        ):
            km.call("PUT", f"/api/settings/{key}", {"value": value})
    devices = add_people(km, monday)
    # The files' weeks before the Monday do not exist; DEMO_DAYS loads less of them.
    since = max(monday, today - timedelta(days=days))
    since_ms = int(datetime(since.year, since.month, since.day, tzinfo=TZ).timestamp() * 1000)
    feeds = {}
    for p in PEOPLE:
        after = max(iso_ms(devices[p.key].get("lastFixtime")), since_ms - 1)
        feeds[p.key] = Feed(devices[p.key], fixes(DATA / f"{p.key}.csv.gz", monday, after))
    history_long = not set_up_before(km, devices) or any(
        f.next[0] < now_ms - 86_400_000 for f in feeds.values()
    )
    # Side by side: the receiver takes several uploads at once.
    failed = []

    def history(feed):
        try:
            send_history(km, feed, now_ms)
        except Exception as e:
            failed.append(e)

    threads = [threading.Thread(target=history, args=(f,)) for f in feeds.values()]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    if failed:
        raise failed[0]
    log.info("history sent in %.0f s", time.time() - started)

    def finish():
        finish_setup(km, devices, feeds, history_long)
        log.info("the demo is full after %.0f s", time.time() - started)

    threading.Thread(target=finish, daemon=True).start()
    live(km, feeds)


if __name__ == "__main__":
    main()
