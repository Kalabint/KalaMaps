"""Four simulated people and two taxis for the demo stack: their past weeks, then live.

Talks to KalaMaps over HTTP only, as an administrator and as their phones would. The fixes
come from demo_people.py, laid on the calendar so that the weeks end with the current one,
and repeated after that; the taxis drive their loop round after round. The Monday they start on is part
of each device's identifier: a restart continues where it stopped, and a fix sent twice
(same id, the epoch millisecond) adds nothing.
"""

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

from demo_people import (
    DAYS,
    PEOPLE,
    TAXI_RING_MS,
    TAXIS,
    TZ,
    first_monday,
    metres,
    spots,
    stream,
)

log = logging.getLogger("demo-cars")
DEVICES = [*PEOPLE, *TAXIS]
# Above the history, so the rolling window cuts nothing off its front.
WINDOW_DAYS = DAYS + 8
BATCH = 1000  # fixes per upload, well below the receiver's 512 KB
LIVE_EVERY_S = 2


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
            data = urllib.parse.urlencode(form, doseq=True).encode()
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

    def sign_in(self, user, password, actions=("setup", "login")):
        """Creates the first account, or signs in with it."""
        for action in actions:
            form = {"username": user, "password": password}
            if action == "setup":
                form["confirm"] = password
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
    """{key: device} of the people and the taxis, where they have one."""
    out = {}
    for d in km.call("GET", "/api/devices"):
        for p in DEVICES:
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
    missing = [p for p in DEVICES if p.key not in known]
    if missing:
        # A device takes the window's length when it is added.
        km.call("PUT", "/api/settings/loader.coverage_window_days", {"value": WINDOW_DAYS})
    for p in missing:
        uid = f"demo-{p.key}-{monday:%Y%m%d}"
        km.call("POST", "/api/devices/phone", {"name": p.name, "uniqueId": uid})
    return known_devices(km)


def name_places(km, add):
    """Home and Work of everybody, by name; `add` those where the user has no place yet.

    A place there that is called just Home or Work gets the person's name too.
    """
    there = km.call("GET", "/api/places")["places"]
    for person in PEOPLE:
        for kind, name, spot in spots(person):
            near = [p for p in there if metres(spot, (p["lat"], p["lon"])) < 150]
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


# ── a public demo (docker-compose.public.yml) ─────────────────────────────────

WATCH_EVERY_S = 60


def unflatten(values, i):
    """The value at `i` of the flat list a page's __data.json holds (devalue); what is of a
    type of its own (a date) is left out."""
    if i < 0:
        return None
    value = values[i]
    if isinstance(value, dict):
        return {k: unflatten(values, j) for k, j in value.items()}
    if isinstance(value, list):
        if value and isinstance(value[0], str):
            return None
        return [unflatten(values, j) for j in value]
    return value


def find_user(km, name):
    """The account of that name as Settings > Users shows it, or None."""
    for node in km.call("GET", "/settings/users/__data.json")["nodes"]:
        data = (node or {}).get("data")
        if data and "users" in data[0]:
            return next(
                (u for u in unflatten(data, data[0]["users"]) if u["username"] == name), None
            )
    raise RuntimeError("the users page holds no list of users")


def save_user(km, user_id, form):
    """Save on a user's page; `new` makes the account."""
    status = km.request("POST", f"/settings/users/{user_id}?/save", form=form)[0]
    if status != 200:
        raise RuntimeError(f"saving user {user_id}: {status}")


def keep_visitor(km, name, password, devices, reset):
    """The visitor's account: no rights, no change of its own password, the demo's devices
    and no other. Made where it is missing; `reset` writes the password too. Returns
    whether it was made or reset."""
    user = find_user(km, name)
    wanted = sorted(f"{d['serverId']}:{d['id']}" for d in devices.values())
    form = {}
    # `active` ticked keeps it enabled; isAdmin and passwordChange stay unticked.
    wrong = user is not None and (
        user["isAdmin"] or user["disabled"] or user["expiresAt"] or not user["readonly"]
    )
    if user is None or reset or wrong:
        form = {"name": name, "active": "on", "password": password}
    # without `devices` the page's Save leaves them as they are
    if user is None or sorted(user["deviceKeys"]) != wanted:
        form |= {"devices": "on", "deviceIds": wanted}
    if user is None:
        form["username"] = name
    if form:
        save_user(km, "new" if user is None else user["id"], form)
    return reset or user is None


def visitor_places(base, name, password):
    """Places belong to their user: the visitor gets Home and Work of everybody too."""
    own = KalaMaps(base)
    try:
        own.sign_in(name, password, actions=("login",))
        name_places(own, add=True)
    except (RuntimeError, OSError) as e:
        log.warning("no places for the visitor: %s", e)


def watch_visitor(km, admin, name, password, devices):
    """Makes the account again when it is gone or has other rights."""
    while True:
        time.sleep(WATCH_EVERY_S)
        try:
            if keep_visitor(km, name, password, devices, reset=False):
                log.info("the visitor's account was made again")
                visitor_places(km.base, name, password)
        except (RuntimeError, OSError, KeyError) as e:
            log.warning("the visitor's account: %s", e)
            try:
                km.sign_in(*admin, actions=("login",))  # its session may have ended
            except (RuntimeError, OSError) as again:
                log.warning("%s", again)


def open_to_public(km, devices, env):
    """The visitor's account. Nothing without its variables."""
    name = env.get("DEMO_VISITOR")
    if not name:
        return
    password = env["DEMO_VISITOR_PASSWORD"]
    if name == env["DEMO_USER"]:
        raise RuntimeError("the visitor must not have the administrator's name")
    keep_visitor(km, name, password, devices, reset=True)
    visitor_places(km.base, name, password)
    admin = (env["DEMO_USER"], env["DEMO_PASSWORD"])
    threading.Thread(
        target=watch_visitor, args=(km, admin, name, password, devices), daemon=True
    ).start()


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


def history_from(person, monday, now_ms, days):
    """The epoch ms after which a device's history is sent. The files' weeks before the
    Monday do not exist and `days` (DEMO_DAYS) loads less of them. A taxi has one ring up to
    now and no more, so that no row is left standing when the ring turns."""
    today = datetime.fromtimestamp(now_ms / 1000, TZ).date()
    since = max(monday, today - timedelta(days=days))
    midnight = int(datetime(since.year, since.month, since.day, tzinfo=TZ).timestamp() * 1000)
    if person in TAXIS:
        return max(midnight - 1, now_ms - TAXI_RING_MS)
    return midnight - 1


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
    open_to_public(km, devices, os.environ)
    feeds = {}
    for p in DEVICES:
        since_ms = history_from(p, monday, now_ms, days)
        after = max(iso_ms(devices[p.key].get("lastFixtime")), since_ms)
        feeds[p.key] = Feed(devices[p.key], stream(p, monday, after))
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
