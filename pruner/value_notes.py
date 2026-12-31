"""
Value notes: the value extremes the dropped fixes between two kept rows held, stored
as a jsonb note (km_pruned.att_compressed) on the later kept row.

The pruner keeps rows by distance and the keepalive bead, never by value, so a dip or
peak between two kept rows (an engine start's 12 V sag) is lost to every reader of the
archive. A note restores the extremes without keeping more rows; see
docs/design/contracts.md.

A kept row (the host) owns the stretch its skipped_points counts: the clean fixes since
the previous kept row, credited forward exactly as forward_credit does. Fixes after the
last kept row of a span belong to the next kept row, whenever it lands, so a span's
notes never look past its last host. Per channel, the neighbours are the previous kept
row and the host itself, where they carry a valid value of it; an unknown previous row
(the span's first host, nothing known before it) carries nothing. The stretch's min is
stored when it lies strictly below the lowest of those values, its max when strictly
above the highest. When no neighbour carries the channel, both are stored. Ties take
the earliest fix. A row's own attributes are never touched; nothing outside = no note.

event (the I/O element that triggered the record) and alarm (a string such as a
harsh-driving type) are codes, not levels, so they are categorical keys (CATEGORICAL),
not min/max channels. Per stretch, every distinct value among the dropped fixes that
neither neighbouring kept row carries in the same key is stored, taken at its earliest
fix, in time order. Nothing is lost: an event is either on a kept row or in a note.

Encoding (encode / decode), flat, offsets in whole seconds before the host:

    {"<key><": [value, seconds_before_this_row, ign],   min
     "<key>>": [value, seconds_before_this_row, ign],   max
     "<key>":  [value, seconds_before_this_row, ign],   min and max are the same fix
     "event=": [[value, seconds_before_this_row, ign], ...],   categorical, one entry
     "alarm=": [[...], ...]}                                   per distinct value

ign is the extreme fix's ignition, 1/0/null.
"""

from __future__ import annotations

import json
import math
from typing import NamedTuple

# Validity at capture. An invalid sample would take the min slot and hide the real
# dip in the same stretch, so it is dropped here exactly as the readers drop it:
# kalaMaps_webservice/src/lib/server/storage/vehicle.ts ROW (keep the two in step).
# power under 5 V is the unit unplugged; a 0 in io389 / io402 is the CAN value before
# it initialises; io390 (litres x10) is a level only in (0, MAX_FUEL_L * 10].
POWER_MIN_V = 5.0
MAX_FUEL_L = 100

# No notes for these: distance is Traccar's per-fix delta and the axes carry no meaning without context.
NOTE_EXCLUDED = frozenset({"distance", "axisX", "axisY", "axisZ"})


# Categorical keys: every distinct value is kept, no min/max. Not channels in Sample.vals.
CATEGORICAL = ("event", "alarm")


def _valid(key: str, v: float) -> bool:
    if key == "power":
        return v >= POWER_MIN_V
    if key in ("io389", "io402"):
        return v != 0
    if key == "io390":
        return 0 < v <= MAX_FUEL_L * 10
    return True


class Sample(NamedTuple):
    t: float  # epoch seconds
    vals: dict  # channel -> value, valid values only
    ign: int | None  # ignition 1/0, None when the fix does not say
    cats: dict = {}  # categorical key -> value (event, alarm), when the fix carries one


def sample(t, speed, altitude, attributes, speed_factor: float = 1.852) -> Sample:
    """One fix's channels: every attribute holding a JSON number (booleans and
    strings are not channels), plus speed in km/h rounded as drives.ts reads it
    and altitude. Invalid values are absent. event and alarm go to cats (numbers and
    strings alike), not to vals."""
    try:
        a = json.loads(attributes) if attributes else {}
    except ValueError:
        a = {}
    if not isinstance(a, dict):
        a = {}
    vals = {}
    cats = {}
    for k in CATEGORICAL:
        v = a.get(k)
        if isinstance(v, str) or (
            isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
        ):
            cats[k] = v
    for k, v in a.items():
        if k in CATEGORICAL:
            continue
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            continue
        if _valid(k, v):
            vals[k] = v
    if speed is not None:
        vals["speed"] = round(float(speed) * speed_factor, 1)
    if altitude is not None:
        vals["altitude"] = float(altitude)
    ig = a.get("ignition")
    return Sample(float(t), vals, None if ig is None else int(bool(ig)), cats)


def _covered(neighbours, key, v, side) -> bool:
    """Not stored: a neighbour carrying the channel reaches the stretch's extreme (the
    lowest carried value <= the min, the highest >= the max). With no carrier it is
    stored."""
    have = [n.vals[key] for n in neighbours if n is not None and key in n.vals]
    if not have:
        return False
    return min(have) <= v if side == "lo" else max(have) >= v


def _stretch(stretch, neighbours, host_t):
    """The host's note over its stretch: {key: {"lo"|"hi": [...]}, "<key>=": [...]}."""
    notes: dict = {}
    lo, hi, first = {}, {}, {}
    for s in stretch:
        for k, v in s.vals.items():
            if k in NOTE_EXCLUDED:
                continue
            # strict comparison: on a tie the earlier fix (already held) stays
            if k not in lo or v < lo[k][0]:
                lo[k] = (v, s)
            if k not in hi or v > hi[k][0]:
                hi[k] = (v, s)
        for kv in s.cats.items():
            first.setdefault(kv, s)
    for side, ext in (("lo", lo), ("hi", hi)):
        for k, (v, s) in ext.items():
            if not _covered(neighbours, k, v, side):
                notes.setdefault(k, {})[side] = [v, round(host_t - s.t), s.ign]
    for (k, v), s in first.items():
        if not any(n is not None and n.cats.get(k) == v for n in neighbours):
            notes.setdefault(k + "=", []).append([v, round(host_t - s.t), s.ign])
    return notes


def band_notes(
    samples: list, kept: list[bool], prev: Sample | None = None, read=lambda s: s
) -> dict[int, dict]:
    """Notes for one span. samples: the span's clean fixes in fixtime order; `read` turns one
    into its Sample, when it is looked at: a Sample holds a dict of the fix's channels, too
    much to build for a whole band at once. kept: whether
    each is a committed kept row; prev: the kept row just before the span (the bead the
    span continues from), or None when it is not known. Returns {sample index of host:
    note}, only hosts with something outside. Fixes after the last host are not looked at
    (the next kept row owns them)."""
    out: dict[int, dict] = {}
    start, before = 0, prev
    for h, is_kept in enumerate(kept):
        if not is_kept:
            continue
        host = read(samples[h])
        note = _stretch(map(read, samples[start:h]), (before, host), host.t)
        if note:
            out[h] = note
        start, before = h + 1, host
    return out


def encode(note: dict) -> dict:
    """band_notes' {key: {"lo", "hi"}} as stored: "key<" min, "key>" max, a bare "key"
    when both are the same fix; the categorical "key=" lists as they are."""
    out = {}
    for k, ch in note.items():
        if k.endswith("="):
            out[k] = ch
            continue
        lo, hi = ch.get("lo"), ch.get("hi")
        if lo is not None and lo == hi:
            out[k] = lo
            continue
        if lo is not None:
            out[k + "<"] = lo
        if hi is not None:
            out[k + ">"] = hi
    return out


def decode(stored: dict) -> dict:
    """The stored layout back to {key: {"lo"|"hi": [value, offset_s, ign]}}."""
    out: dict = {}
    for k, e in stored.items():
        if k.endswith("="):
            out[k] = e
        elif k.endswith("<"):
            out.setdefault(k[:-1], {})["lo"] = e
        elif k.endswith(">"):
            out.setdefault(k[:-1], {})["hi"] = e
        else:
            out.setdefault(k, {}).update(lo=e, hi=e)
    return out
