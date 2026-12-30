"""One file of tracks -> fixes. The format is told from the content, never from the name.

GPX 1.0 / 1.1, GeoJSON and Google's Records / Timeline. Everything is read as a stream. The
files are untrusted: a DOCTYPE is refused (nothing can be expanded), a value without an end
is cut off. Speeds leave in knots (as KalaMaps stores them), None
where the file has none; a time without a zone is UTC. What a point says beyond that (heart
rate, temperature, ...) is kept by name, as the attributes of its position.
"""

import array
import io
import json
import math
import re
from collections import Counter
from datetime import datetime, timezone
from xml.parsers import expat

MS_TO_KNOTS = 1.943844
KMH_TO_KNOTS = 1 / 1.852
# 1 January 1990: nothing recorded a GPS track for the public before it. A day of slack
# for a clock running ahead.
MIN_MS = 631_152_000_000
FUTURE_MS = 86_400_000
MAX_FIXES = 5_000_000
# How far apart two fixes may be and still say how fast the one between them went. Wide,
# because Google's Timeline has fixes many minutes apart, and a fix left without a speed
# reads as standing: the despiker would take a moving one for a jump.
DERIVE_GAP_MS = 3_600_000
_CHUNK = 1 << 16
_MAX_VALUE = 200_000_000  # characters of one JSON value
_MAX_TEXT = 1000  # characters of one text value of a point
# What one file may hold beyond its fixes: names, and cells (name x point) in memory.
MAX_NAMES = 128
MAX_CELLS = 40_000_000

CUT_OFF = "The file is cut off or damaged."
UNKNOWN = "Not a GPX, GeoJSON or Google Timeline file."


class TrackFileError(Exception):
    """A file that cannot be imported; the message is shown to the user as it is."""


NAN = float("nan")


def _num(v):
    """A finite number from a number or a decimal string, else NaN."""
    if isinstance(v, bool) or v is None:
        return NAN
    try:
        n = float(v)
    except (TypeError, ValueError, OverflowError):
        return NAN
    return n if math.isfinite(n) else NAN


def _at_least_zero(v):
    return v if v >= 0 else NAN


# Other software's names -> the attribute. Traccar's own name where it has one (heartRate,
# temp1). Not "power": that is its supply voltage, and a sports file means watts.
_GPX_NAMES = {
    "hr": "heartRate",
    "heartrate": "heartRate",
    "cad": "cadence",
    "atemp": "temp1",
    "temp": "temp1",
    "wtemp": "waterTemp",
    "power": "watts",
    "PowerInWatts": "watts",
}
# The per-point arrays of a GeoJSON line: toGeoJSON's names, and Strava's.
_GEOJSON_NAMES = {
    **_GPX_NAMES,
    "heart": "heartRate",
    "heartRates": "heartRate",
    "heartrates": "heartRate",
    "cads": "cadence",
    "cadences": "cadence",
    "watts": "watts",
    "powers": "watts",
    "temps": "temp1",
    "atemps": "temp1",
}
_STRAVA = ("heartrates", "cads", "watts", "temps")


def _keep(values, name, v, text=False):
    """One more value of a point, when it is a finite number or a boolean, or a `text`
    the file marks as one."""
    if name == "import" or len(name) > 64:  # "import" marks the rows of a file
        return
    if text:
        values[name] = v[:_MAX_TEXT]
        return
    if isinstance(v, bool) or v in ("true", "false"):
        values[name] = v is True or v == "true"
        return
    n = _num(v)
    # beyond 2^53 a double would change the digits
    if abs(n) < 2**53:
        values[name] = n


_TIME = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*"
    r"(Z|[+-]\d{2}(?::?\d{2})?)?$",
    re.I,
)


def time_ms(v):
    """ISO 8601 (naive = UTC), or epoch seconds or milliseconds; NaN otherwise."""
    n = _num(v)
    if not math.isnan(n):
        return float(round(n * 1000 if abs(n) < 1e11 else n))
    if not isinstance(v, str):
        return NAN
    m = _TIME.match(v.strip())
    if not m:
        return NAN
    y, mo, d, h, mi, s, frac, zone = m.groups()
    try:
        t = datetime(int(y), int(mo), int(d), int(h), int(mi), int(s or 0), tzinfo=timezone.utc)
    except ValueError:
        return NAN
    offset = 0
    if zone and zone.upper() != "Z":
        digits = zone[1:].replace(":", "")
        offset = (int(digits[:2]) * 60 + int(digits[2:4] or 0)) * (-1 if zone[0] == "-" else 1)
    return float(int(t.timestamp()) * 1000 + int(float(frac or 0) * 1000) - offset * 60_000)


# ── GPX ─────────────────────────────────────────────────────────────────────


def _parse_gpx(stream, sink):
    p = expat.ParserCreate()
    state = {"root": None, "version": "", "point": None, "tag": None, "unit": "", "text": []}
    state.update(extensions=False, names=_GPX_NAMES, own=False, type=None)
    seen = Counter()

    def refuse(*_):
        raise TrackFileError("The file declares a DOCTYPE or entities, which are refused.")

    def start(name, attrs):
        name = name.rsplit(":", 1)[-1]
        if state["root"] is None:
            state["root"], state["version"] = name, attrs.get("version", "")
            if name != "gpx":
                raise TrackFileError(UNKNOWN)
            # KalaMaps writes attributes under their stored names: they come back as they are
            if attrs.get("creator") == "KalaMaps":
                state["names"], state["own"] = {}, True
        if name == "trk":
            seen["trk"] += 1
        if name in ("trkpt", "rtept"):
            state["point"] = dict(lat=_num(attrs.get("lat")), lon=_num(attrs.get("lon")), ms=NAN)
            state["extensions"] = False
        elif name == "extensions":
            state["extensions"] = True
        state["tag"], state["unit"], state["text"] = name, attrs.get("unit", ""), []
        # KalaMaps marks a text value, so that its digits are not read as a number
        state["type"] = attrs.get("type") if state["own"] else None

    def text(t):
        if state["point"] is not None and len(state["text"]) < 64:
            state["text"].append(t)

    def end(name):
        name = name.rsplit(":", 1)[-1]
        point = state["point"]
        if point is None:
            return
        if name == state["tag"]:
            raw = "".join(state["text"])
            v = raw.strip()
            if name == "time":
                point["ms"] = time_ms(v)
            elif name == "ele":
                point["altitude"] = _num(v)
            elif name == "speed":
                # GPX 1.0 and Garmin give m/s; KalaMaps' own export says km/h
                factor = KMH_TO_KNOTS if state["unit"] == "km/h" else MS_TO_KNOTS
                point["speed"] = _at_least_zero(_num(v)) * factor
            elif name == "course":
                point["course"] = _num(v)
            elif name == "accuracy":
                point["accuracy"] = _at_least_zero(_num(v))
            elif state["extensions"] and state["type"] == "string":
                _keep(point.setdefault("extras", {}), name, raw, text=True)
            elif state["extensions"] and v:
                _keep(point.setdefault("extras", {}), state["names"].get(name, name), v)
            state["tag"] = None
        if name == "extensions":
            state["extensions"] = False
        if name == "trkpt":
            seen["track"] += 1
            sink(**point)
            state["point"] = None
        elif name == "rtept":
            seen["route"] += 1
            if not math.isnan(point["ms"]):
                seen["timed"] += 1
                sink(**point)
            state["point"] = None

    p.StartDoctypeDeclHandler = refuse
    p.EntityDeclHandler = refuse
    p.StartElementHandler = start
    p.EndElementHandler = end
    p.CharacterDataHandler = text
    try:
        while chunk := stream.read(_CHUNK):
            p.Parse(chunk, False)
        p.Parse(b"", True)
    except (expat.ExpatError, ValueError, LookupError) as e:
        raise TrackFileError(CUT_OFF) from e
    if seen["route"] and not seen["timed"] and not seen["track"]:
        raise TrackFileError("This file holds a planned route without times, not a recorded one.")
    return f"GPX {state['version']}".strip(), seen["trk"]


# ── JSON: GeoJSON and Google's exports ──────────────────────────────────────


class _Json:
    """A large JSON document read value by value."""

    def __init__(self, text):
        self.text, self.buf, self.pos, self.eof = text, "", 0, False
        self.decoder = json.JSONDecoder()

    def _more(self):
        # as much again as is held: a value of any size is decoded a few times at most
        chunk = self.text.read(max(_CHUNK, len(self.buf) - self.pos))
        self.buf, self.pos, self.eof = self.buf[self.pos :] + chunk, 0, not chunk
        if len(self.buf) > _MAX_VALUE:
            raise TrackFileError(CUT_OFF)

    def peek(self):
        """The next character that is not space; "" at the end."""
        while True:
            while self.pos < len(self.buf) and self.buf[self.pos] in " \t\r\n":
                self.pos += 1
            if self.pos < len(self.buf) or self.eof:
                return self.buf[self.pos : self.pos + 1]
            self._more()

    def take(self, chars):
        c = self.peek()
        if not c or c not in chars:
            raise TrackFileError(CUT_OFF)
        self.pos += 1
        return c

    def value(self):
        self.peek()
        while True:
            try:
                v, end = self.decoder.raw_decode(self.buf, self.pos)
                # a number at the very end of what is held may go on
                if end < len(self.buf) or self.eof:
                    self.pos = end
                    return v
            except (ValueError, RecursionError) as e:
                if self.eof:
                    raise TrackFileError(CUT_OFF) from e
            self._more()

    def items(self):
        self.take("[")
        if self.peek() == "]":
            self.pos += 1
            return
        while True:
            yield self.value()
            if self.take(",]") == "]":
                return


def _lat_lng(v):
    """ "47.1°, 8.2°" or "geo:47.1,8.2" -> (lat, lon)."""
    m = (
        re.match(r"^(?:geo:)?\s*(-?\d+(?:\.\d+)?)°?\s*,\s*(-?\d+(?:\.\d+)?)°?", v.strip())
        if isinstance(v, str)
        else None
    )
    return (float(m[1]), float(m[2])) if m else (NAN, NAN)


def _list(v):
    return v if isinstance(v, list) else []


def _dict(v):
    return v if isinstance(v, dict) else {}


def _record(r, sink):
    """Takeout's Records.json: one element of `locations`."""
    sink(
        time_ms(r.get("timestamp", r.get("timestampMs"))),
        _num(r.get("latitudeE7")) / 1e7,
        _num(r.get("longitudeE7")) / 1e7,
        speed=_at_least_zero(_num(r.get("velocity"))) * MS_TO_KNOTS,
        course=_at_least_zero(_num(r.get("heading"))),
        altitude=_num(r.get("altitude")),
        accuracy=_at_least_zero(_num(r.get("accuracy"))),
    )


def _segment(s, sink):
    """One element of `semanticSegments` (or of an iPhone's top-level list)."""
    for p in map(_dict, _list(s.get("timelinePath"))):
        ms = (
            time_ms(p["time"])
            if "time" in p
            else time_ms(s.get("startTime"))
            + _num(p.get("durationMinutesOffsetFromStartTime")) * 60_000
        )
        sink(ms, *_lat_lng(p.get("point")))


def _raw_signal(s, sink):
    p = _dict(s.get("position"))
    if not p:
        return
    sink(
        time_ms(p.get("timestamp")),
        *_lat_lng(p.get("LatLng", p.get("latLng"))),
        speed=_at_least_zero(_num(p.get("speedMetersPerSecond"))) * MS_TO_KNOTS,
        altitude=_num(p.get("altitudeMeters")),
        accuracy=_at_least_zero(_num(p.get("accuracyMeters"))),
    )


def _feature(f, sink):
    """One GeoJSON feature or bare geometry; returns how many line points had no time."""
    geometry = _dict(f.get("geometry")) if f.get("type") == "Feature" else f
    props = _dict(f.get("properties"))
    coords = _list(geometry.get("coordinates"))

    def at(c, ms, extras=None):
        p = _list(c) + [None] * 3
        sink(ms, _num(p[1]), _num(p[0]), altitude=_num(p[2]), extras=extras)

    kind = geometry.get("type")
    if kind == "Point":
        at(coords, time_ms(props.get("time", props.get("timestamp", props.get("datetime")))))
        return 0
    if kind not in ("LineString", "MultiLineString"):
        return 0
    nested = kind == "MultiLineString"
    lines = [_list(x) for x in (coords if nested else [coords])]
    per_point = _dict(props.get("coordinateProperties"))

    def split(v):
        return [_list(x) for x in (v if nested else [v])]

    times = split(_list(props.get("coordTimes", per_point.get("times"))))
    given = {**{k: props[k] for k in _STRAVA if k in props}, **per_point}
    others = [
        (_GEOJSON_NAMES.get(k, k), split(v))
        for k, v in given.items()
        if k != "times" and isinstance(v, list)
    ]
    untimed = 0
    for i, line in enumerate(lines):
        stamps = times[i] if i < len(times) else []
        if not stamps:
            untimed += len(line)
            continue
        for k, c in enumerate(line):
            extras = {}
            for name, per_line in others:
                if i < len(per_line) and k < len(per_line[i]):
                    _keep(extras, name, per_line[i][k])
            at(c, time_ms(stamps[k] if k < len(stamps) else None), extras)
    return untimed


def _parse_json(text, sink):
    doc = _Json(text)
    found, stamped, untimed = "", [0], 0

    def counted(*a, **k):
        stamped[0] += 1
        sink(*a, **k)

    def item(key, v):
        nonlocal found, untimed
        if not isinstance(v, dict):
            return
        if key == "locations":
            found = "Google Records"
            _record(v, counted)
        elif key == "semanticSegments" or (key is None and "startTime" in v):
            found = "Google Timeline"
            _segment(v, counted)
        elif key == "rawSignals":
            found = "Google Timeline"
            _raw_signal(v, counted)
        elif key == "features":
            found = "GeoJSON"
            untimed += _feature(v, counted)

    rest = {}
    if doc.peek() == "[":
        for v in doc.items():
            item(None, v)
    else:
        doc.take("{")
        while doc.peek() != "}":
            key = doc.value()
            if not isinstance(key, str):
                raise TrackFileError(CUT_OFF)
            doc.take(":")
            if key in ("locations", "semanticSegments", "rawSignals", "features") and (
                doc.peek() == "["
            ):
                for v in doc.items():
                    item(key, v)
            else:
                rest[key] = doc.value()
            if doc.peek() != "}":
                doc.take(",")
        doc.take("}")
    if doc.peek():
        raise TrackFileError(CUT_OFF)
    if rest.get("type") in ("Feature", "LineString", "MultiLineString", "Point"):
        found = "GeoJSON"
        untimed += _feature(rest, counted)
    if not found:
        raise TrackFileError(UNKNOWN)
    if untimed and not stamped[0]:
        raise TrackFileError("The lines in this file have no times (coordTimes).")
    for _ in range(untimed):
        sink(NAN, NAN, NAN)
    return found


# ── the whole file ──────────────────────────────────────────────────────────


def _encoding(head):
    if head[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return "utf-16"
    return "utf-8-sig"


def metres(lat1, lon1, lat2, lon2):
    """Great-circle distance."""
    rad = math.pi / 180
    a = (
        math.sin((lat2 - lat1) * rad / 2) ** 2
        + math.cos(lat1 * rad) * math.cos(lat2 * rad) * math.sin((lon2 - lon1) * rad / 2) ** 2
    )
    return 12_742_000 * math.asin(min(1, math.sqrt(a)))


_COLS = 7  # ms, lat, lon, speed, course, altitude, accuracy


class Track:
    """The usable fixes of a file in time order, one per millisecond."""

    def __init__(self, fmt, data, order, skipped, tracks, extras, numbers, texts):
        self.format, self._data, self._order, self.skipped = fmt, data, order, skipped
        self.tracks = tracks
        # name -> a column by row, NaN = none, as long as the last row that has one.
        # A name in none of `numbers` holds booleans, stored as 1 and 0.
        self._extras, self._numbers = extras, numbers
        self._texts = texts  # name -> {row: text}

    def _named(self, i):
        row, out = self._order[i], {}
        for name, col in self._extras.items():
            if row >= len(col) or math.isnan(v := col[row]):
                continue
            if name not in self._numbers:
                out[name] = v == 1
            else:
                out[name] = int(v) if v.is_integer() else v
        for name, by_row in self._texts.items():
            if row in by_row:
                out[name] = by_row[row]
        return out

    def __len__(self):
        return len(self._order)

    def _row(self, i):
        at = self._order[i] * _COLS
        return self._data[at : at + _COLS]

    def fixes(self, start, stop):
        """[(ms, lat, lon, speed, course, altitude, accuracy, derived, extras)], None = not
        known, extras = {name: value} of what else the point says.
        A missing speed is worked out from the straight line between the fixes on both sides
        (one side at an end or a long gap), so that a single jump out and back reads as
        standing and is still recognised as a jump."""
        out = []
        n = len(self)
        for i in range(start, min(stop, n)):
            ms, lat, lon, speed, course, altitude, accuracy = self._row(i)
            derived = False
            if math.isnan(speed):
                a = self._row(i - 1) if i and ms - self._row(i - 1)[0] <= DERIVE_GAP_MS else None
                b = (
                    self._row(i + 1)
                    if i + 1 < n and self._row(i + 1)[0] - ms <= DERIVE_GAP_MS
                    else None
                )
                if a is not None or b is not None:
                    a = self._row(i) if a is None else a
                    b = self._row(i) if b is None else b
                    seconds = (b[0] - a[0]) / 1000
                    speed = metres(a[1], a[2], b[1], b[2]) / seconds * MS_TO_KNOTS
                    derived = True
            if not 0 <= course <= 360:
                course = NAN
            values = [None if math.isnan(v) else v for v in (speed, course, altitude, accuracy)]
            named = self._named(i) if self._extras or self._texts else {}
            out.append((int(ms), lat, lon, *values, derived, named))
        return out

    def summary(self):
        """What the file holds: points, first and last (ms), km, bounds, derived speeds."""
        km, derived, bounds, prev = 0.0, 0, None, None
        for i in range(len(self)):
            _ms, lat, lon, speed, *_ = self._row(i)
            if prev is not None:
                km += metres(prev[0], prev[1], lat, lon) / 1000
            prev = (lat, lon)
            if bounds is None:
                bounds = [lon, lat, lon, lat]
            else:
                bounds = [
                    min(bounds[0], lon),
                    min(bounds[1], lat),
                    max(bounds[2], lon),
                    max(bounds[3], lat),
                ]
            derived += math.isnan(speed)
        return {
            "format": self.format,
            "tracks": self.tracks,
            "points": len(self),
            "first": int(self._row(0)[0]) if len(self) else None,
            "last": int(self._row(len(self) - 1)[0]) if len(self) else None,
            "km": round(km, 3),
            "bounds": bounds,
            "derived": derived,
            "skipped": dict(self.skipped),
        }


def parse(stream, now_ms):
    """The Track of one file, read from a binary stream. Raises TrackFileError."""
    stream = stream if isinstance(stream, io.BufferedReader) else io.BufferedReader(stream)
    data = array.array("d")
    skipped = Counter()
    columns, numbers, texts, cells = {}, set(), {}, 0

    def keep(row, extras):
        nonlocal cells
        for name, value in extras.items():
            if isinstance(value, str):
                if name not in texts and len(columns) + len(texts) >= MAX_NAMES:
                    continue
                cells += 1 + len(value) // 8  # a cell holds 8 bytes
                if cells > MAX_CELLS:
                    raise TrackFileError("The file holds too many values per point.")
                texts.setdefault(name, {})[row] = value
                continue
            col = columns.get(name)
            if col is None:
                if len(columns) + len(texts) >= MAX_NAMES:
                    continue
                col = columns[name] = array.array("d")
            gap = row - len(col)
            cells += gap + 1
            if cells > MAX_CELLS:
                raise TrackFileError("The file holds too many values per point.")
            if gap:
                col.extend(array.array("d", [NAN]) * gap)
            col.append(value)
            if type(value) is not bool:
                numbers.add(name)

    def sink(ms, lat, lon, speed=NAN, course=NAN, altitude=NAN, accuracy=NAN, extras=None):
        if math.isnan(ms):
            skipped["noTime"] += 1
        elif ms < MIN_MS or ms > now_ms + FUTURE_MS:
            skipped["time"] += 1
        elif not (-90 <= lat <= 90 and -180 <= lon <= 180):
            skipped["place"] += 1
        elif lat == 0 and lon == 0:
            skipped["zero"] += 1
        elif len(data) >= MAX_FIXES * _COLS:
            raise TrackFileError(f"The file holds more than {MAX_FIXES} points.")
        else:
            if extras:
                keep(len(data) // _COLS, extras)
            data.extend((ms, lat, lon, speed, course, altitude, accuracy))

    try:
        head = stream.peek(512)[:512]
        encoding = _encoding(head)
        start = head.decode(encoding, "ignore").lstrip()
        if not start:
            raise TrackFileError("The file is empty.")
        if start.startswith("<"):
            fmt, tracks = _parse_gpx(stream, sink)
        else:
            tracks = None  # the other formats name no tracks
            text = io.TextIOWrapper(stream, encoding=encoding, newline="")
            if start[0] not in "{[":
                raise TrackFileError(UNKNOWN)
            fmt = _parse_json(text, sink)
    except UnicodeError as e:
        raise TrackFileError(UNKNOWN) from e
    except (EOFError, OSError) as e:  # a cut or broken gzip stream
        raise TrackFileError(CUT_OFF) from e

    n = len(data) // _COLS
    order = sorted(range(n), key=lambda i: data[i * _COLS])
    kept = array.array("l")
    for i in order:
        if kept and data[i * _COLS] == data[kept[-1] * _COLS]:
            a, b = kept[-1] * _COLS, i * _COLS
            same = data[a + 1] == data[b + 1] and data[a + 2] == data[b + 2]
            skipped["duplicate" if same else "sameTime"] += 1
            continue
        kept.append(i)
    return Track(fmt, data, kept, skipped, tracks, columns, numbers, texts)
