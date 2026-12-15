"""Value notes (value_notes.py), the gap-close keep (RobustConfig.gap_close_keep) and
prune_band's accounting when km_pruned has the att_compressed column (the gate is
pruner._has_notes, read in prune_band).

  - note rule: a stretch's min/max is stored only when strictly outside the range of
    the neighbours that carry the channel (both sides when none does; the band edge
    carries nothing); ties take the earliest fix; whole-second offsets; validity at
    capture (a 3 V sample does not take the 8.59 V dip's slot); the flat encoding
  - gap-close keep: off = byte-identical to the pre-flag machine (golden ids pinned from the core as
    it was before the flag); on = the last fix before a silence is kept
  - prune_band, column present: a note covers exactly the rows its row's skipped_points
    counts (forward credit), every extreme stays reachable, close_next rewrites the closed
    bead's note
  - prune_band, column absent: the same rows, SQL and tuple shape as before notes existed
"""

import hashlib
import json
import math
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pruner_core import Kept, Point, RobustConfig, prune  # noqa: E402
from test_slow_movement import slow_climb  # noqa: E402
from value_notes import NOTE_EXCLUDED, Sample, band_notes, decode, encode, sample  # noqa: E402

import pruner  # noqa: E402

LAT0, LON0 = 47.0, 8.0
M_PER_DEG_LAT = 111194.93
JITTER = [(0.0, 0.0), (2.0, -1.0), (-2.0, 1.0), (1.0, 2.0), (-1.0, -2.0)]


def _at(north_m, east_m):
    return (
        LAT0 + north_m / M_PER_DEG_LAT,
        LON0 + east_m / (M_PER_DEG_LAT * math.cos(math.radians(LAT0))),
    )


def S(t, ign=1, **vals):
    return Sample(float(t), vals, ign)


# ── note rule ────────────────────────────────────────────────────────────────


def test_sample_validity_and_channels():
    attrs = json.dumps(
        {
            "power": 3.0,  # unplugged: absent
            "io389": 0,  # CAN not initialised: absent
            "io402": 15660,
            "io390": 1300,  # above MAX_FUEL_L * 10: absent
            "io48": 0,  # valid zero (not one of the zero-is-absent channels)
            "motion": True,  # boolean: not a channel
            "vin": "WV1",  # string: not a channel
            "event": 240,  # categorical: in cats, not a channel
            "alarm": "harshBraking",
            "ignition": False,
        }
    )
    s = sample(100, 10.0, 512.0, attrs)
    assert s.vals == {"io402": 15660, "io48": 0, "speed": 18.5, "altitude": 512.0}
    assert s.ign == 0
    assert s.cats == {"event": 240, "alarm": "harshBraking"}
    assert sample(0, None, None, json.dumps({"power": 5.0})).vals == {"power": 5.0}
    assert sample(0, None, None, None) == Sample(0.0, {}, None)


def test_invalid_sample_does_not_hide_the_dip():
    # kept 12.4 V .. dropped 12.5, 3.0 (unplugged), 8.59, 12.0 .. kept 12.3 V
    raw = [
        (0, 12.4, True),
        (10, 12.5, False),
        (20, 3.0, False),
        (30, 8.59, False),
        (40, 12.0, False),
        (50, 12.3, True),
    ]
    samples = [sample(t, None, None, json.dumps({"power": v, "ignition": True})) for t, v, _ in raw]
    notes = band_notes(samples, [k for *_, k in raw])
    # host 5's stretch is 10..40
    assert notes[5]["power"]["lo"] == [8.59, 20, 1]
    assert notes[5]["power"]["hi"] == [12.5, 40, 1]


def test_inside_both_neighbours_stores_nothing():
    s = [S(0, power=12.0), S(1, power=12.2), S(2, power=12.4)]
    assert band_notes(s, [True, False, True]) == {}


def test_one_neighbour_reaching_the_extreme_covers_it():
    # min 11.9 is not below the left neighbour 11.8: no lo. max 12.6 is above both: hi.
    s = [S(0, power=11.8), S(1, power=11.9), S(2, power=12.6), S(3, power=12.4)]
    assert band_notes(s, [True, False, False, True]) == {3: {"power": {"hi": [12.6, 1, 1]}}}


def test_one_carrying_neighbour_is_the_range():
    # the right neighbour is a heartbeat row without io36: the stretch is compared with
    # the left one alone. 800 is above 700 (hi), not below it (no lo).
    s = [S(0, power=12.0, io36=700), S(1, power=12.1, io36=800), S(2, power=12.2)]
    assert band_notes(s, [True, False, True]) == {2: {"io36": {"hi": [800, 1, 1]}}}


def test_constant_can_key_after_an_engine_off_row_stores_nothing():
    # the case that tripled the size: the previous kept row (engine off) lacks the CAN
    # keys, the stretch and the host hold the same constant
    s = [S(0, power=12.0), S(1, power=11.0, io48=32), S(2, power=14.0, io48=32)]
    assert band_notes(s, [True, False, True]) == {2: {"power": {"lo": [11.0, 1, 1]}}}


def test_no_carrying_neighbour_stores_both_sides():
    s = [S(0, power=12.0), S(1, io36=800), S(2, io36=900, ign=0), S(3, power=12.2)]
    n = band_notes(s, [True, False, False, True])
    assert n == {3: {"io36": {"lo": [800, 2, 1], "hi": [900, 1, 0]}}}
    # a single fix: min and max are the same fix, stored once
    n = band_notes([S(0, power=12.0), S(1, io36=800), S(3, power=12.2)], [True, False, True])
    assert encode(n[2]) == {"io36": [800, 2, 1]}


def test_ties_take_the_earliest_fix():
    s = [S(0, power=12.0), S(1, power=9.0, ign=0), S(2, power=9.0), S(3, power=12.0)]
    assert band_notes(s, [True, False, False, True])[3]["power"]["lo"] == [9.0, 2, 0]


def test_offsets_are_whole_seconds():
    s = [S(0, power=12.0), S(0.99, power=9.0), S(3.0, power=12.0)]
    assert band_notes(s, [True, False, True])[2]["power"]["lo"] == [9.0, 2, 1]


def test_span_start_and_trailing_rows():
    # The span's first host has the bead the span continues from (prev) as its neighbour,
    # or nothing when that is unknown: then the host alone is the range. Rows after the last
    # host belong to the next kept row and are not looked at.
    s = [
        S(0, power=12.0, io36=5),  # stretch of host 1: below the host, io36 uncarried
        S(1, power=12.2),  # host
        S(2, power=12.25),  # stretch of host 3: inside 12.2 / 12.3, nothing
        S(3, power=12.3),  # host
        S(4, power=11.0),  # trailing: the next host's
    ]
    kept = [False, True, False, True, False]
    n = band_notes(s, kept)
    assert n == {1: {"power": {"lo": [12.0, 1, 1]}, "io36": {"lo": [5, 1, 1], "hi": [5, 1, 1]}}}
    # a known previous bead carrying both channels covers them
    prev = S(-5, power=12.0, io36=5)
    assert band_notes(s, kept, prev) == {}


def test_excluded_channels_get_no_note():
    s = [
        S(0, power=12.0, distance=1.0, axisX=5, axisY=5, axisZ=5),
        S(1, power=12.1, distance=99.0, axisX=-500, axisY=500, axisZ=9),
        S(2, power=12.2, distance=2.0, axisX=6, axisY=6, axisZ=6),
    ]
    n = band_notes(s, [True, False, True])
    assert n == {}
    assert NOTE_EXCLUDED == {"distance", "axisX", "axisY", "axisZ"}
    # the sample still carries them: a kept row's own attributes are untouched
    assert "distance" in sample(0, None, None, json.dumps({"distance": 3.0})).vals


def test_encode_decode():
    note = {
        "power": {"lo": [8.588, 117, 1]},
        "io36": {"hi": [1645, 13, 1]},
        "io48": {"lo": [32, 5, None], "hi": [32, 5, None]},
        "io40": {"lo": [1, 9, 0], "hi": [7, 3, 0]},
    }
    enc = encode(note)
    assert enc == {
        "power<": [8.588, 117, 1],
        "io36>": [1645, 13, 1],
        "io48": [32, 5, None],
        "io40<": [1, 9, 0],
        "io40>": [7, 3, 0],
    }
    assert decode(enc) == note


def C(t, ign=1, **cats):
    return Sample(float(t), {}, ign, cats)


def test_categorical_keeps_every_distinct_value_at_its_earliest_fix():
    # 240 and 239 are dropped and uncarried; 31 is the left neighbour's own event;
    # a repeated 240 is stored once, at its first fix; time order of first fixes
    s = [
        C(0, event=31),
        C(10, ign=0, event=240),
        C(20, event=239),
        C(30, event=240),
        C(40, event=31),
        C(50, event=1),
    ]
    n = band_notes(s, [True, False, False, False, False, True])
    assert n == {5: {"event=": [[240, 40, 0], [239, 30, 1]]}}
    assert encode(n[5]) == {"event=": [[240, 40, 0], [239, 30, 1]]}
    assert decode(encode(n[5])) == n[5]


def test_categorical_covered_by_either_neighbour_and_alarm_strings():
    s = [
        C(0, event=240, alarm="harshBraking"),
        C(1, event=240, alarm="harshBraking"),
        C(2, event=7, alarm="overspeed"),
        C(3, event=7, alarm="harshBraking"),
    ]
    # event 240 is the left row's, 7 the right row's; alarm overspeed is carried by neither
    assert band_notes(s, [True, False, False, True]) == {3: {"alarm=": [["overspeed", 1, 1]]}}


def test_categorical_span_start_and_trailing_rows():
    s = [C(0, event=5), C(1, event=6), C(2, event=6), C(3, event=8), C(4, event=9)]
    # leading stretch of host 1: event 5 (the host alone carries 6); the rest is the next host's
    assert band_notes(s, [False, True, False, False, False]) == {1: {"event=": [[5, 1, 1]]}}


def test_categorical_does_not_disturb_numeric_notes():
    s = [
        Sample(0.0, {"power": 12.0}, 1, {"event": 1}),
        Sample(1.0, {"power": 9.0}, 1, {"event": 240}),
        Sample(2.0, {"power": 12.0}, 1, {"event": 1}),
    ]
    n = band_notes(s, [True, False, True])
    assert n == {2: {"power": {"lo": [9.0, 1, 1]}, "event=": [[240, 1, 1]]}}


def test_no_kept_row_no_notes():
    assert band_notes([S(0, power=1.0)], [False]) == {}


# ── gap-close keep ───────────────────────────────────────────────────────────


def _gap_trace():
    """Dwell 30 min at 10 s, 2 h silence, dwell 10 min, 2 km east at 5 m/s with a
    90 min silence in the middle of the drive, then 80 min of dwell at 10 s."""
    pts, t, pid = [], 1_700_000_000.0, 1
    east = 0.0

    def add(t, north, e, kmh):
        nonlocal pid
        lat, lon = _at(north, e)
        pts.append(Point(pid, t, lon, lat, kmh))
        pid += 1

    for i in range(180):
        dn, de = JITTER[i % len(JITTER)]
        add(t, dn, east + de, 0.0)
        t += 10
    t += 7200
    for i in range(60):
        dn, de = JITTER[i % len(JITTER)]
        add(t, dn, east + de, 0.0)
        t += 10
    for i in range(400):
        if i == 202:
            t += 5400
        east += 5
        add(t, 0.0, east, 18.0)
        t += 1
    for i in range(480):
        dn, de = JITTER[i % len(JITTER)]
        add(t, dn, east + de, 0.0)
        t += 10
    return pts


def _digest(kept):
    return hashlib.sha256(
        repr([(k.p.id, k.kind, k.represented) for k in kept]).encode()
    ).hexdigest()[:16]


# (len, sha256[:16]) of prune(trace, RobustConfig()) on the core as it was before the flag existed,
# re-pinned for the settle-boundary change (gap was 204 00fac9c1a58347dd): "gap" now settles
# across its 90 min silence mid-drive
GOLDEN = {"gap": (205, "1df9d2d2247812d7"), "climb": (97, "8d21ee285f9831ce")}


def test_flag_off_is_the_pre_flag_machine():
    for name, trace in (("gap", _gap_trace()), ("climb", slow_climb())):
        kept = prune(trace, RobustConfig())
        assert (len(kept), _digest(kept)) == GOLDEN[name], name
        assert prune(trace, RobustConfig(gap_close_keep=False)) == kept


def test_flag_on_keeps_the_last_fix_before_each_silence():
    trace = _gap_trace()
    off = {k.p.id for k in prune(trace, RobustConfig())}
    on = {k.p.id: k for k in prune(trace, RobustConfig(gap_close_keep=True))}
    before_gap = [a.id for a, b in zip(trace, trace[1:]) if b.t - a.t > 3840.0]
    assert len(before_gap) == 2
    for pid in before_gap:
        assert pid not in off
        assert pid in on
    # stopped -> bead, moving -> movement point
    assert on[before_gap[0]].kind == 1
    assert on[before_gap[1]].kind == 0
    # up to the first silence nothing changes; after a keep the decimation anchor moves,
    # so later keeps may shift
    assert {i for i in off if i <= before_gap[0]} | {before_gap[0]} == {
        i for i in on if i <= before_gap[0]
    }
    # represented stays a partition of the input up to the last kept fix
    last = max(on)
    assert sum(k.represented + 1 for k in on.values()) == sum(1 for p in trace if p.id <= last)


# ── prune_band ───────────────────────────────────────────────────────────────


class _Cur:
    """Records SQL. `closed` / `gap_rows` script the close_next statements."""

    def __init__(self, km):
        self.km, self.last = km, ""

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.last = sql
        self.km.log.append((sql, params))

    def fetchone(self):
        return self.km.closed if "RETURNING" in self.last else None

    def fetchall(self):
        return self.km.gap_rows


class _Km:
    def __init__(self, closed=None, gap_rows=None):
        self.log, self.closed, self.gap_rows = [], closed, gap_rows or []

    def cursor(self):
        return _Cur(self)

    def commit(self):
        pass


def _fixtime(epoch):
    return datetime.fromtimestamp(epoch, tz=timezone.utc).replace(tzinfo=None)


def _src_rows():
    """_fetch_rows tuples: (id, epoch, lon, lat, fixtime, speed_knots, course, alt, acc,
    attributes). Power sags on every 37th fix, a few fixes are unplugged."""
    rows = []
    for p in _gap_trace():
        i = p.id
        power = 3.1 if i % 53 == 0 else (8.0 + (i % 7) / 10 if i % 37 == 0 else 12.0 + (i % 5) / 10)
        attrs = {"power": power, "io36": (i * 37) % 3000, "ignition": p.speed > 0}
        rows.append(
            (
                i,
                p.t,
                p.lon,
                p.lat,
                _fixtime(p.t),
                p.speed / 1.852,
                0.0,
                500 + i % 11,
                5.0,
                json.dumps(attrs),
            )
        )
    return rows


def _patch(monkeypatch, rows, notes_on):
    got = {}
    monkeypatch.setattr(pruner, "_fetch_rows", lambda km, s, d, a, b: [r for r in rows if r[1] < b])
    monkeypatch.setattr(pruner, "_has_notes", lambda km: notes_on)
    monkeypatch.setattr(
        pruner, "assign_levels", lambda kept, tiers: {k.p.id: (3, None) for k in kept}
    )

    def capture(cur, sql, values, template=None, page_size=None):
        got.update(sql=sql, rows=values, template=template)

    monkeypatch.setattr(pruner.psycopg2.extras, "execute_values", capture)
    return got


# a stored row: (server, id, dev, fixtime, lon, lat, speed, course, alt, acc, attrs, d, t,
#                skipped_points, skipped_idsum [, note])
SKIPPED, NOTE = 13, 15


def test_prune_band_notes_follow_the_claim(monkeypatch):
    rows = _src_rows()
    got = _patch(monkeypatch, rows, True)
    t0, t1 = rows[0][1], rows[-1][1]
    for lo, hi in ((t0, t1 + 1), (t0 + 1000, t0 + 9000 + 5400), (t0 + 3600, t1 - 600)):
        n, _max_id, _end = pruner.prune_band(_Km(), "srv", 1, lo, hi, [])
        assert "att_compressed" in got["sql"] and got["template"].endswith(", %s::jsonb)")
        band = [r for r in rows if lo <= r[1] < hi]
        out = got["rows"]
        by_id = {r[0]: r for r in band}
        kept_t = sorted(by_id[r[1]][1] for r in out)
        # the rows after the last bead are the next bead's; everything before is credited
        credited = [r for r in band if r[1] <= kept_t[-1]]
        assert sum(r[SKIPPED] + 1 for r in out) == len(credited)
        assert n == len(out)
        for i, r in enumerate(sorted(out, key=lambda r: by_id[r[1]][1])):
            host_t = by_id[r[1]][1]
            prev_t = kept_t[i - 1] if i else lo
            for ch in decode(json.loads(r[NOTE] or "{}")).values():
                for v, dt, _ign in [ch] if isinstance(ch, list) else ch.values():
                    ft = host_t - dt
                    assert prev_t <= ft < host_t
        # every channel's extremes up to the last bead stay reachable from rows + notes
        for key in ("power", "io36", "speed", "altitude"):
            vals = [sample(r[1], r[5], r[7], r[9]).vals.get(key) for r in credited]
            vals = [v for v in vals if v is not None]
            have = [sample(by_id[r[1]][1], r[6], r[8], r[10]).vals.get(key) for r in out]
            for r in out:
                ch = decode(json.loads(r[NOTE] or "{}")).get(key, {})
                have += [e[0] for e in ch.values()]
            have = [v for v in have if v is not None]
            assert (min(have), max(have)) == (min(vals), max(vals)), key


def test_continuing_after_a_bead_uses_it_as_neighbour(monkeypatch):
    rows = [
        (i, 1000.0 + i, 8.0, 47.0, _fixtime(1000.0 + i), 0.0, 0.0, 0, 5.0, json.dumps({"power": p}))
        for i, p in enumerate([12.0, 12.1, 12.0, 12.2, 12.3], start=1)
    ]
    got = _patch(monkeypatch, rows, True)
    # id 1 is the stored bead: the run continues after it; row 5 is kept as the span's last
    monkeypatch.setattr(pruner, "prune", lambda pts, cfg: [Kept(pts[-1], 0)])
    pruner.prune_band(_Km(), "srv", 1, 1001.0, 1010.0, [], after=(_fixtime(1001.0), 1))
    # stretch 2..4 (12.1, 12.0, 12.2) against neighbours 12.0 (bead 1) and 12.3 (host)
    assert [r[1] for r in got["rows"]] == [5]
    assert got["rows"][0][SKIPPED] == 3
    assert got["rows"][0][NOTE] is None
    # without the bead known, the host alone is the range: 12.0 is below it and stored
    got = _patch(monkeypatch, rows, True)
    monkeypatch.setattr(pruner, "prune", lambda pts, cfg: [Kept(pts[-1], 0)])
    pruner.prune_band(_Km(), "srv", 1, 1001.0, 1010.0, [])
    assert json.loads(got["rows"][0][NOTE]) == {"power<": [12.0, 4, None]}


def test_close_next_rewrites_the_closed_beads_note(monkeypatch):
    # ten still fixes: the machine keeps only the first; the stored bead after the span is
    # row 10, and its claim is rewritten with a note over the rows 2..10 (a dip at row 5)
    rows = [
        (
            i,
            1000.0 + i,
            8.0,
            47.0,
            _fixtime(1000.0 + i),
            0.0,
            0.0,
            0,
            5.0,
            json.dumps({"power": 8.0 if i == 5 else 12.0 + i / 100, "ignition": True}),
        )
        for i in range(1, 11)
    ]
    _patch(monkeypatch, rows, True)
    km = _Km(closed=(_fixtime(1010.0), 10), gap_rows=rows[1:])
    pruner.prune_band(km, "srv", 1, None, 1010.0, [], close_next=(_fixtime(1010.0), 10))
    update = [
        (s, p) for s, p in km.log if s.lstrip().startswith("UPDATE km_pruned SET att_compressed")
    ]
    assert len(update) == 1
    note, *_ = update[0][1]
    # neighbours: row 1 (12.01, the span's bead) and row 10 (12.1): the dip is below both
    assert json.loads(note) == {"power<": [8.0, 5, 1]}


def test_column_absent_is_the_pruner_before_notes(monkeypatch):
    # the old km_pruned: same kept rows as the machine without the flag, the INSERT as it
    # was before notes existed, no note in the tuples, no extra statement
    rows = _src_rows()
    got = _patch(monkeypatch, rows, False)
    seen = {}
    real_prune = pruner.prune

    def spy(points, cfg):
        seen["cfg"] = cfg
        return real_prune(points, cfg)

    monkeypatch.setattr(pruner, "prune", spy)
    km = _Km()
    t0, t1 = rows[0][1], rows[-1][1]
    pruner.prune_band(km, "srv", 1, t0, t1 + 1, [])
    assert seen["cfg"] == RobustConfig() and not seen["cfg"].gap_close_keep
    assert [r[1] for r in got["rows"]] == [
        k.p.id for k in real_prune([pruner._point(r) for r in rows], RobustConfig())
    ]
    assert all(len(r) == 15 for r in got["rows"])
    assert got["sql"] == (
        "INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, course, "
        "altitude, accuracy, attributes, d_log2, t_log2, skipped_points, skipped_idsum) "
        "VALUES %s"
    )
    assert got["template"] == (
        "(%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s, %s, %s, %s, %s, "
        "%s, %s, %s)"
    )
    assert all("att_compressed" not in s for s, _ in km.log)


def test_close_next_without_the_column_writes_no_note(monkeypatch):
    rows = _src_rows()[:20]
    _patch(monkeypatch, rows, False)
    km = _Km(closed=(rows[-1][4], rows[-1][0]), gap_rows=rows)
    pruner.prune_band(km, "srv", 1, None, rows[-1][1], [], close_next=True)
    assert all("att_compressed" not in s for s, _ in km.log)


def test_has_notes_reads_the_column_once(monkeypatch):
    for present in (True, False):
        monkeypatch.setattr(pruner, "_notes_col", {})
        km = _Km()
        monkeypatch.setattr(_Cur, "fetchone", lambda self, p=present: (1,) if p else None)
        assert pruner._has_notes(km) is present
        assert pruner._has_notes(km) is present
        assert len(km.log) == 1 and "att_compressed" in km.log[0][0]
