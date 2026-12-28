"""
Despike pre-pass — upstream data cleaning, decoupled from decimation.

Input: any point with .id / .t / .lon / .lat / .speed (km/h) / .acc (m).
Delete-only: a fix is kept verbatim or dropped; nothing is ever moved or
synthesized. Deterministic, single forward scan, no speed ceiling: planes and
trains are real.

One measure runs through all of it: does the device's own speed (Doppler, it
knows nothing of the position) account for the way between two fixes? A JUMP is
a step that outruns the faster of its two ends by more than jump_kmh.

  P0  accuracy ceiling   — ONE-SIDED: a fix CLAIMING > acc_ceiling_m is dropped;
      a low or absent value proves nothing (a 34 km spike claimed 11.7 m).
      Exception: a moving fix whose step from or to a neighbour is what its own
      speed says. Some phones claim 150-350 m on every fix of a train ride they
      track to a few per cent. A chain of a mast's places can agree with its
      speed too, but it leads back to the stay: P2 drops it there.

  P1  jump               — a fix entered and left by a jump that ends up near
      where it began: aside and back. So does a run of still fixes on one spot
      (a cached place sent again). Progress along the way is no jump, however
      fast: devices report 0 km/h on network fixes of a ride.

  P2  dwell-excursion machine. While the recent window is a settled dwell (span
      >= anchor_span_sec, robust scatter <= anchor_scatter_m), a fix beyond
      bar = bar_k * max(scatter, floor) from the centre opens an excursion. The
      centre stays FROZEN: the excursion must not drag its own reference.
        - RETURN, the next fix inside the bar, however late. Dropped as
            drift — slow (median speed < jitter_gate), unless the way was
                    travelled (carried by the device's speed, no jump) and
                    either driven (a tenth of it above ride_kmh: a car that
                    parks out there has a median of 0) or as long as a walk to
                    a shop (trip_sec; fake trips measured stay below)
            edge  — got further from the dwell than edge_kmh allows
            hop   — crossed the bar by a jump, out or back
            snap  — the way back is missing: path about as long as the reach,
                    with an unseen stretch in it
        - MOVE, still out after real_move_sec: kept, the machine settles
          wherever the device ends up. A slow one is a move if its own speed
          took it out of drift's reach (a short drive and the parking after it),
          else if it ended far out and not by a teleport. A jump and a step
          across a silence of real_move_sec say nothing of the fixes around
          them: they count as far as the own speed bears them out.
        - END OF DATA: kept, reported as `unresolved`. The commit cursor must
          not advance past an open excursion (DespikeResult.unresolved_t0).

      Time and speed out count from the last fix inside the bar, or from the
      first of a run on the very same coordinates: a tracker without satellites
      repeats its last place, and a tunnel is no teleport. A dwell is only
      recognised after anchor_span_sec, so after a short stop the car is often
      well out by then; the fixes sent in between stay accepted and count as the
      excursion's lead.

The rules and what they were measured on: docs/design/contracts.md.
"""

from __future__ import annotations

import math
from bisect import bisect_left, bisect_right, insort
from collections import Counter, deque
from dataclasses import dataclass
from statistics import median
from typing import NamedTuple


class DPoint(NamedTuple):
    id: int
    t: float  # epoch seconds
    lon: float
    lat: float
    speed: float  # km/h
    acc: float  # reported accuracy in metres, 0 = absent


_R = 6371008.8


def _m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return _R * 2 * math.asin(math.sqrt(x))


def _d(a, b):
    return _m(a.lat, a.lon, b.lat, b.lon)


@dataclass
class DespikeConfig:
    acc_ceiling_m: float = 100.0
    acc_match: float = 0.5  # over the ceiling a step may differ from the own speed by this share
    jump_kmh: float = 50.0  # a step this much faster than the device's own speed is a jump
    still_kmh: float = 5.0  # fixes of a run on one spot are slower than this
    run_max_sec: float = 60.0  # longer on one spot is a stay
    window_sec: float = 900.0  # trailing window for the robust dwell reference
    max_window_points: int = 1000  # ...also capped by COUNT: a malfunctioning device
    # re-sends the same buffered fixes thousands of times (37,259 rows on 179
    # fixtimes measured). Clean data stays below it (683 in 900 s measured), and
    # 1000 fixes still span anchor_span_sec at up to 3.3 Hz.
    anchor_span_sec: float = 300.0  # window must cover this long to count as a dwell
    anchor_scatter_m: float = 100.0  # ...and have robust scatter below this
    scatter_floor_m: float = 16.0
    bar_k: float = 4.0  # excursion bar = bar_k * max(scatter, floor)
    jitter_gate_kmh: float = 2.778  # an excursion with a median speed below is slow
    ride_kmh: float = 20.0  # faster than on foot
    trip_sec: float = 600.0  # fake slow trips measured: up to 563 s; real walks from 626 s
    carried_share: float = 0.25  # the own speed accounts for at least this much of the way.
    # Not half: a walk between network fixes at 0 km/h reaches a third
    drift_reach_m: float = 400.0  # a drift the own speed knows nothing of stays within
    edge_kmh: float = 150.0  # departure-edge implied speed above = teleport
    real_move_sec: float = 900.0  # excursion observed this long = genuine departure
    # (longest fooled excursion = 248 s; the cap must comfortably exceed it or
    # storms escape as "moves" and the post-move re-anchor window is blind)
    snap_path_frac: float = 1.3  # a real way back is driven: path 1.75 x reach measured


@dataclass
class DespikeResult:
    kept: list
    rejects: list  # (DPoint, reason) — reasons: acc jump drift edge hop snap
    unresolved: int
    exc_log: list  # per excursion: dict(verdict, n, t0, t1, max_disp_m, path_m,
    #   med_kmh) — verdict "keep"/"move"/"unresolved"/reason

    @property
    def n_in(self) -> int:
        return len(self.kept) + len(self.rejects)

    def reject_counts(self) -> Counter:
        return Counter(reason for _, reason in self.rejects)

    @property
    def unresolved_t0(self):
        """Start epoch of the excursion still open at end of data, or None.
        The service must not commit past it — the verdict needs the next fix."""
        for e in reversed(self.exc_log):
            if e["verdict"] == "unresolved":
                return e["t0"]
        return None


def _dt(a, b):
    return max(b.t - a.t, 1.0)


def _kmh(d, a, b):
    return d / _dt(a, b) * 3.6


def _excess(d, a, b):
    """How much faster than the device's own speed it covered the d metres from a to b."""
    return _kmh(d, a, b) - max(a.speed, b.speed)


def _poor_flags(pts, cfg):
    """P0: ids over the accuracy ceiling that no step to a neighbour bears out."""
    bad = set()
    for i, p in enumerate(pts):
        if not p.acc or p.acc <= cfg.acc_ceiling_m:
            continue
        steps = [(pts[i - 1], p)] if i else []
        if i + 1 < len(pts):
            steps.append((p, pts[i + 1]))
        moving = p.speed > cfg.jitter_gate_kmh
        if not moving or all(
            abs(_kmh(_d(a, b), a, b) - p.speed) > cfg.acc_match * p.speed for a, b in steps
        ):
            bad.add(p.id)
    return bad


def _jump_flags(pts, cfg):
    """P1: ids of fixes, or runs of still fixes on one spot, that lie aside of the way."""
    bad = set()
    n = len(pts)
    i = 1
    while i < n - 1:
        before, p = pts[i - 1], pts[i]
        d_in = _d(before, p)
        if _excess(d_in, before, p) > cfg.jump_kmh:
            j = i
            while (
                j + 1 < n
                and max(p.speed, pts[j + 1].speed) <= cfg.still_kmh
                and pts[j + 1].t - p.t <= cfg.run_max_sec
                and _d(p, pts[j + 1]) <= cfg.scatter_floor_m
            ):
                j += 1
            if j == n - 1:
                break
            after = pts[j + 1]
            d_out = _d(pts[j], after)
            # noise within a dwell is no jump of a whole run
            seen = j == i or min(d_in, d_out) > cfg.bar_k * cfg.scatter_floor_m
            if (
                seen
                and _excess(d_out, pts[j], after) > cfg.jump_kmh
                and 2 * _d(before, after) < d_in + d_out
            ):
                bad.update(q.id for q in pts[i : j + 1])
                i = j
        i += 1
    return bad


class _Window:
    """The trailing fixes, their latitudes and longitudes kept sorted: the centre of
    the dwell costs no pass over the window, and its scatter is only worked out for a
    fix that is far enough out to need it."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.fixes: deque = deque()
        self.lats: list = []
        self.lons: list = []

    def add(self, p):
        fixes, cfg = self.fixes, self.cfg
        fixes.append(p)
        insort(self.lats, p.lat)
        insort(self.lons, p.lon)
        while len(fixes) > 1 and (
            p.t - fixes[0].t > cfg.window_sec or len(fixes) > cfg.max_window_points
        ):
            q = fixes.popleft()
            del self.lats[bisect_left(self.lats, q.lat)]
            del self.lons[bisect_left(self.lons, q.lon)]

    def _mostly_within(self, values, centre, reach):
        inside = bisect_right(values, centre + reach) - bisect_left(values, centre - reach)
        return 2 * inside >= len(values)

    def left_by(self, p):
        """(lat, lon, bar) of the settled dwell p lies outside of, or None."""
        cfg, fixes, n = self.cfg, self.fixes, len(self.fixes)
        if n < 5 or fixes[-1].t - fixes[0].t < cfg.anchor_span_sec:
            return None
        h = n // 2
        lats, lons = self.lats, self.lons
        clat = lats[h] if n % 2 else (lats[h - 1] + lats[h]) / 2
        clon = lons[h] if n % 2 else (lons[h - 1] + lons[h]) / 2
        far = _m(p.lat, p.lon, clat, clon)
        if far <= cfg.bar_k * cfg.scatter_floor_m:
            return None
        # quick no for a moving device: a median distance within anchor_scatter_m
        # needs half of the latitudes and of the longitudes that close
        reach = math.degrees(cfg.anchor_scatter_m / _R) * 1.001
        if not self._mostly_within(lats, clat, reach):
            return None
        reach /= max(math.cos(math.radians(min(abs(clat) + 0.01, 90.0))), 1e-9)
        if not self._mostly_within(lons, clon, reach):
            return None
        scatter = median(_m(q.lat, q.lon, clat, clon) for q in fixes)
        if scatter > cfg.anchor_scatter_m:
            return None
        bar = cfg.bar_k * max(scatter, cfg.scatter_floor_m)
        return (clat, clon, bar) if far > bar else None

    def departure(self, dwell):
        """The fix the way out starts from, and the accepted fixes after it."""
        clat, clon, bar = dwell
        left, lead = None, []
        for q in reversed(self.fixes):
            if left is None:
                # half of the window lies within the scatter, so within the bar
                if _m(q.lat, q.lon, clat, clon) <= bar:
                    left = q
                else:
                    lead.append(q)
            elif (q.lat, q.lon) == (left.lat, left.lon):
                left = q
            else:
                break
        return left, lead[::-1]


def despike(points, cfg: DespikeConfig | None = None) -> DespikeResult:
    cfg = cfg or DespikeConfig()

    # Flagged fixes are always dropped, but serve P2 as evidence.
    flagged = dict.fromkeys(_poor_flags(points, cfg), "acc")
    good = [p for p in points if p.id not in flagged]
    flagged |= dict.fromkeys(_jump_flags(good, cfg), "jump")
    rejects = [(p, flagged[p.id]) for p in points if p.id in flagged]

    kept: list = []
    exc_log: list = []
    win = _Window(cfg)
    dwell = None  # (lat, lon, bar), frozen while an excursion is open
    left = None  # last fix at the dwell
    lead: list = []  # accepted fixes after it, already beyond the bar
    exc: list = []  # fixes of the open excursion that may be kept
    shadow: list = []  # its flagged ones, evidence only
    pre_flagged: list = []  # flagged fixes since the last accepted one: the earliest
    # evidence of an excursion that opens now (0 -> 192 km/h, all over the ceiling)

    def reach_of(fixes):
        clat, clon, _bar = dwell
        return max(_m(clat, clon, q.lat, q.lon) for q in fixes)

    def classify(ret, back):
        """Why the excursion goes, or None. ret is the fix that ends it: inside the bar
        (back) or the first one after real_move_sec. The edge tests need a closed
        bracket: a real departure gets away fast as well."""
        bar = dwell[2]
        way = [left]
        for q in (*lead, *exc, ret):
            if (q.lat, q.lon) != (way[-1].lat, way[-1].lon):
                way.append(q)
        steps = [(_d(a, b), a, b) for a, b in zip(way, way[1:])]
        # small ones are a receiver catching up with a car by a few dozen metres
        hops = [
            (a, b)
            for d, a, b in steps
            if (over := _excess(d, a, b)) > cfg.jump_kmh and over / 3.6 * _dt(a, b) > bar / 2
        ]

        speeds = sorted(q.speed for q in exc)
        if median(speeds) < cfg.jitter_gate_kmh:
            apart = {(a, b) for _, a, b in steps if b.t - a.t > cfg.real_move_sec}.union(hops)
            own = path = 0.0
            for d, a, b in steps:
                borne = min(d, max(a.speed, b.speed) / 3.6 * (b.t - a.t))
                own += borne
                path += borne if (a, b) in apart else d
            carried = own >= cfg.carried_share * path
            travelled = carried and not hops
            ridden = travelled and speeds[int(0.9 * (len(speeds) - 1))] >= cfg.ride_kmh
            if back:
                real = ridden or travelled and ret.t - left.t >= cfg.trip_sec
            else:
                end, reach = reach_of([ret]), reach_of(exc)
                gone = min(own, reach) if apart else reach
                teleport = any(
                    2 * d > end and _excess(d, a, b) > cfg.edge_kmh
                    for d, a, b in steps
                    if b.t - a.t <= cfg.real_move_sec
                )
                real = (
                    ridden
                    or (carried and gone > 2 * cfg.bar_k * cfg.scatter_floor_m)
                    or (reach > cfg.drift_reach_m and 2 * end >= reach and not teleport)
                )
            if not real:
                return "drift"
        if not back:
            return None

        # Only the EXCESS beyond the bar counts: a fix just past it a second after the
        # last one inside is a lap. Long gaps protect themselves: big dt, low rate.
        ev = sorted(lead + exc + [q for q in shadow if flagged[q.id] == "acc"], key=lambda q: q.t)
        if max(_kmh(reach_of([q]) - bar, left, q) for q in ev) > cfg.edge_kmh:
            return "edge"
        if any((reach_of([a]) > bar) != (reach_of([b]) > bar) for a, b in hops):
            return "hop"
        reach = reach_of(ev)
        if reach > 2 * bar and max(d for d, _, _ in steps) > bar / 2:
            # with a lead the way out started at the last fix inside the bar
            legs = [left, *ev] if lead else ev
            if sum(_d(a, b) for a, b in zip(legs, legs[1:])) < cfg.snap_path_frac * reach:
                return "snap"
        return None

    def log_exc(verdict):
        ev = sorted(exc + shadow, key=lambda q: q.t)
        exc_log.append(
            {
                "verdict": verdict,
                "n": len(ev),
                "t0": ev[0].t,
                "t1": ev[-1].t,
                "max_disp_m": reach_of(ev),
                "path_m": sum(_d(a, b) for a, b in zip(ev, ev[1:])),
                "med_kmh": median(q.speed for q in ev),
            }
        )

    def close(ret, back):
        nonlocal dwell, exc, shadow
        if back:
            # over the ceiling and it led nowhere: P0's exception was for a ride
            poor = [q for q in exc if q.acc > cfg.acc_ceiling_m]
            flagged.update((q.id, "acc") for q in poor)
            rejects.extend((q, "acc") for q in poor)
            shadow += poor
            exc = [q for q in exc if q.id not in flagged]
        reason = classify(ret, back) if exc else "acc"
        log_exc(reason or ("keep" if back else "move"))
        if reason:
            rejects.extend((q, reason) for q in exc)
        else:
            kept.extend(exc)
        dwell, exc, shadow = None, [], []

    for p in points:
        if dwell is not None:
            outside = _m(p.lat, p.lon, dwell[0], dwell[1]) > dwell[2]
            if p.id in flagged:
                if outside:
                    shadow.append(p)
                continue
            if outside and p.t - min(q[0].t for q in (exc, shadow) if q) <= cfg.real_move_sec:
                exc.append(p)
                continue
            close(p, back=not outside)
            if outside:
                win = _Window(cfg)
        elif p.id in flagged:
            pre_flagged.append(p)
            continue
        else:
            dwell = win.left_by(p)
            if dwell is not None:
                left, lead = win.departure(dwell)
                exc = [p]
                shadow = [q for q in pre_flagged if reach_of([q]) > dwell[2]]
                pre_flagged = []
                continue
            pre_flagged = []
        win.add(p)
        kept.append(p)

    unresolved = len(exc)
    if exc:
        log_exc("unresolved")
        kept.extend(exc)

    return DespikeResult(kept, rejects, unresolved, exc_log)
