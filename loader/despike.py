"""
Despike pre-pass — upstream data cleaning, decoupled from decimation.

Corpus-validated (stationary excursions >150 m 263 -> 0, the spike window 0
kept, moving tracks untouched). Input: any point with .id / .t / .lon / .lat /
.speed (km/h) / .acc (m) — the service passes pruner_core.Point. Service
addition here: DespikeResult.unresolved_t0 (commit-cursor deferral).

Three passes, cheap to expensive, each on the survivors of the previous.
Delete-only: a fix is kept verbatim or dropped; nothing is ever moved or
synthesized (MUST 4). Deterministic, single forward scan.

  P0  accuracy ceiling   — ONE-SIDED: a fix CLAIMING > acc_ceiling_m is unusable
      at any LOD and is dropped; a low/absent value proves nothing (the 34 km
      spike claimed 11.7 m — accuracy must never be a keep-reason). Catches the
      device-fooled LBS chains whose Doppler agrees with the false motion
      (a diagonal chain: acc 130-140 m, plausible speeds).

  P1  kinematic          — implied-vs-device disagreement: min implied speed
      over BOTH edges (so a teleport doesn't flag its innocent neighbours)
      > kin_implied_min AND device < kin_device_max AND ratio > kin_ratio.
      Catches the device~0 teleports (incl. post-gap ones — NO dt restriction,
      the 34 km spike sits at dt=138 s). M4: legit ratio maxes at 8.54x.

  P2  dwell-excursion machine — the load-bearing prong. While the recent
      window is a settled dwell (span >= anchor_span_sec, robust scatter <=
      anchor_scatter_m), points beyond bar = bar_k * max(scatter, floor) from
      the FROZEN centre (the excursion must not drag the
      reference) open an excursion buffer. Resolution is EVENT-DRIVEN:
        - RETURN  — next fix back inside the bar (wall-clock gaps don't
          matter: S6's return arrives after a 55-min phone-off gap; S5 shows
          50-110 min gaps are normal). The bracketed excursion is judged:
            drift — median device speed < jitter_gate (S2 streaks, S1 slow
                    drift; device~0 wander out-and-back at any magnitude)
            ramp  — speed > ramp_kmh within ramp_sec of leaving a CONFIRMED
                    dwell (S6: 0->192 km/h in 10 s; S1 fooled burst at 100 kn;
                    no ground vehicle departs a parking spot like that, and a
                    plane is already fast at cruise and never brackets back
                    to one staypoint)
            edge  — peak displacement RATE from the dwell: max over the
                    excursion of dist(frozen centre, q)/(q.t - prev_in.t)
                    > edge_kmh. Subsumes the classic teleport (34 km in
                    138 s = 896 km/h) and still fires when another pass has
                    thinned the buffer (S6 after P0: 3.5 km reached ~75 s
                    after leaving = 168 km/h from standstill). Long gaps
                    self-protect: big dt -> low rate. 147 km/h is the
                    measured real-travel max; the threshold sits above it.
          No rule fired -> legit short out-and-back (the S2 side lobe), kept.
        - REAL MOVE — excursion outlasts real_move_sec observed: a genuine
          departure (any trip, a plane after takeoff); everything kept,
          machine unanchors and re-settles wherever the device lands.
        - END OF DATA — conservative keep, reported as `unresolved` (service
          integration: the commit cursor must not advance past an open
          excursion — defer the tail to the next run instead).

      NO speed ceiling anywhere — planes are legit (S4-family constraint).
      Spikes never enter the window, so they cannot poison the reference
      (the GP-despiking literature's core lesson, done with median/MAD).

Corpus mapping: S1 teleports -> P1/edge; S1 fooled burst -> ramp; S1 slow
drift -> drift; S2 streaks -> drift, side lobe -> no-rule keep; S3 circuit ->
inside bar, untouched; S6 -> ramp (Doppler agrees, return after gap); planes
-> real-move keep.
"""
from __future__ import annotations

import math
from collections import Counter, deque
from dataclasses import dataclass
from statistics import median
from typing import NamedTuple


class DPoint(NamedTuple):
    id: int
    t: float      # epoch seconds
    lon: float
    lat: float
    speed: float  # km/h
    acc: float    # reported accuracy in metres, 0 = absent


_R = 6371008.8


def _m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return _R * 2 * math.asin(math.sqrt(x))


@dataclass
class DespikeConfig:
    acc_ceiling_m: float = 100.0
    kin_implied_min_kmh: float = 50.0
    kin_device_max_kmh: float = 5.0
    kin_ratio: float = 10.0
    window_sec: float = 900.0       # trailing window for the robust dwell reference
    max_window_points: int = 1000   # ...also hard-cap the window by COUNT. The window
                                    # is bounded by fixtime (900 s), but a malfunctioning
                                    # device re-transmits the same buffered fixes
                                    # thousands of times (same fixtime, distinct id): a
                                    # device has a 37,259-row window over just 179 distinct
                                    # fixtimes (re-sent over 5 days of servertime). They
                                    # all fall in one fixtime-window, so anchor()'s
                                    # per-point medians go O(N*W) and wedge the loader at
                                    # 101% CPU. 1000 exceeds the corpus max 900 s window
                                    # (683, so the cap never triggers there -> verdicts
                                    # unchanged); on clean data 1000 fixes still span
                                    # >=300 s (the anchor_span gate) up to 3.3 Hz, past
                                    # real density (p99 = 1 Hz). A duplicate storm is
                                    # stationary, so capping keeps the dwell and drops
                                    # no spike.
    anchor_span_sec: float = 300.0  # window must cover this long to count as a dwell
    anchor_scatter_m: float = 100.0  # ...and have robust scatter below this
    scatter_floor_m: float = 16.0
    bar_k: float = 4.0              # excursion bar = bar_k * max(scatter, floor)
    jitter_gate_kmh: float = 2.778  # returning excursion, median device speed below = drift
    ramp_kmh: float = 150.0         # this fast within ramp_sec of leaving a dwell = fooled
    ramp_sec: float = 30.0
    edge_kmh: float = 150.0         # departure-edge implied speed above = teleport
    real_move_sec: float = 900.0    # excursion observed this long = genuine departure
                                    # (longest fooled excursion = 248 s; the cap
                                    # must comfortably exceed it or storms escape as
                                    # "moves" and the post-move re-anchor window is blind)
    snap_path_frac: float = 1.3     # returning excursion with path < frac * disp has no
                                    # return leg in the data — it teleported back (a real
                                    # return DRIVES back: a return path = 1.75x disp).
                                    # Applied only when disp > 2 * bar.


@dataclass
class DespikeResult:
    kept: list
    rejects: list   # (DPoint, reason) — reasons: acc kin drift ramp edge
    unresolved: int
    exc_log: list   # per resolved excursion: dict(verdict, n, t0, t1,
                    #   max_disp_m, path_m, med_kmh) — verdict "keep"/reason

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


def _kinematic_flags(pts, cfg):
    bad = set()
    n = len(pts)
    for i, p in enumerate(pts):
        if p.speed > cfg.kin_device_max_kmh:
            continue
        edges = []
        if i > 0:
            a = pts[i - 1]
            edges.append(_m(a.lat, a.lon, p.lat, p.lon) / max(p.t - a.t, 1.0) * 3.6)
        if i < n - 1:
            b = pts[i + 1]
            edges.append(_m(p.lat, p.lon, b.lat, b.lon) / max(b.t - p.t, 1.0) * 3.6)
        if not edges:
            continue
        m = min(edges)
        if m > cfg.kin_implied_min_kmh and m > cfg.kin_ratio * max(p.speed, 1.0):
            bad.add(i)
    return bad


def despike(points, cfg: DespikeConfig | None = None) -> DespikeResult:
    cfg = cfg or DespikeConfig()
    rejects = []
    flagged = {}             # id -> reason; flagged points are ALWAYS rejected,
                             # but still serve as excursion EVIDENCE below

    # P0 — accuracy ceiling (one-sided)
    for p in points:
        if p.acc and p.acc > cfg.acc_ceiling_m:
            flagged[p.id] = "acc"
            rejects.append((p, "acc"))

    # P1 — kinematic disagreement, on P0 survivors (neighbour adjacency after
    # the acc removals, so a high-acc chain doesn't shield a teleport's edges)
    s0 = [p for p in points if p.id not in flagged]
    bad = _kinematic_flags(s0, cfg)
    for i, p in enumerate(s0):
        if i in bad:
            flagged[p.id] = "kin"
            rejects.append((p, "kin"))

    # P2 — dwell-excursion machine. Flagged points never enter the window or
    # the output, but while an excursion is open they join its evidence
    # (shadow members): S6's ramp lives in fixes P0 already rejected — the
    # classification must still see them or the thinned remainder slips through.
    kept: list = []
    win: deque = deque()
    exc: list = []           # unflagged excursion members (keep candidates)
    shadow: list = []        # flagged members — evidence only
    pre_flagged: list = []   # flagged fixes since the last accepted point: if an
                             # excursion opens, they are its earliest evidence
                             # (S6's 0->192 ramp is entirely acc-flagged and
                             # precedes the first unflagged far fix)
    exc_log: list = []
    frozen = None            # (clat, clon, bar) at candidacy open
    prev_in = None           # last accepted point before the excursion opened

    def trim(t):
        while len(win) > 1 and t - win[0].t > cfg.window_sec:
            win.popleft()
        while len(win) > cfg.max_window_points:
            win.popleft()

    def anchor():
        if len(win) < 5 or win[-1].t - win[0].t < cfg.anchor_span_sec:
            return None
        clat = median(p.lat for p in win)
        clon = median(p.lon for p in win)
        scat = median(_m(p.lat, p.lon, clat, clon) for p in win)
        if scat > cfg.anchor_scatter_m:
            return None
        return clat, clon, cfg.bar_k * max(scat, cfg.scatter_floor_m)

    def classify(ret=None, edges=True):
        """Judge an excursion. exc holds the keep-candidates; ramp and edge
        draw on exc+shadow (evidence); drift's median uses exc only (the
        verdict applies to what would be kept). ret = the returning point.
        edges=False at the move-hatch: a REAL departure (a plane) shows a huge
        displacement rate too — the edge tests are only valid on a closed
        bracket, the ramp test is dwell-anchored and safe everywhere (a plane
        taxis first; nothing departs a parking spot at >150 km/h in 30 s)."""
        clat, clon, bar = frozen
        ev = sorted(exc + shadow, key=lambda q: q.t)
        if median(q.speed for q in exc) < cfg.jitter_gate_kmh:
            return "drift"
        t0 = prev_in.t if prev_in is not None else ev[0].t
        if any(q.speed > cfg.ramp_kmh and q.t - t0 <= cfg.ramp_sec for q in ev):
            return "ramp"
        if not edges:
            return None
        # peak displacement rate from the dwell (out-teleport / impossible
        # transit; long phone-off gaps self-protect: big dt -> low rate).
        # Only the EXCESS beyond the bar counts — a fix just past the bar a
        # second after the last in-bar fix is a lap, not a teleport (S3).
        if max((_m(clat, clon, q.lat, q.lon) - bar) / max(q.t - t0, 1.0) * 3.6
               for q in ev) > cfg.edge_kmh:
            return "edge"
        # return-edge: drove out, TELEPORTED back (S1 fooled burst: 1.3 km out
        # at "110 km/h", then snap to the dwell — a real return drives back)
        if ret is not None:
            last = ev[-1]
            if (_m(last.lat, last.lon, ret.lat, ret.lon)
                    / max(ret.t - last.t, 1.0) * 3.6) > cfg.edge_kmh:
                return "edge"
        # snapback: the return leg is MISSING from the path — out 1.3 km, path
        # ~= disp, yet here we are back at the dwell (gap-masked teleport-back;
        # the S1 fooled mid-speed family: 10-110 km/h, 150 m-1.3 km, returning
        # with no driven return). A real out-and-back covers the leg twice.
        disp = max(_m(clat, clon, q.lat, q.lon) for q in ev)
        if disp > 2 * bar:
            path = sum(_m(a.lat, a.lon, b.lat, b.lon)
                       for a, b in zip(ev, ev[1:]))
            if path < cfg.snap_path_frac * disp:
                return "snap"
        return None

    def log_exc(verdict):
        clat, clon, _bar = frozen
        ev = sorted(exc + shadow, key=lambda q: q.t)
        path = sum(_m(a.lat, a.lon, b.lat, b.lon) for a, b in zip(ev, ev[1:]))
        exc_log.append({
            "verdict": verdict, "n": len(ev), "t0": ev[0].t, "t1": ev[-1].t,
            "max_disp_m": max(_m(clat, clon, q.lat, q.lon) for q in ev),
            "path_m": path,
            "med_kmh": median(q.speed for q in ev),
        })

    for p in points:
        flag = flagged.get(p.id)

        if frozen is not None:
            clat, clon, bar = frozen
            if flag is not None:
                # already rejected; far flagged fixes still count as evidence
                if _m(p.lat, p.lon, clat, clon) > bar:
                    shadow.append(p)
                continue
            if _m(p.lat, p.lon, clat, clon) <= bar:
                # RETURN — the stationary bracket closed; judge the excursion
                reason = classify(ret=p) if exc else "drift"
                log_exc((reason or "keep") if exc else "shadow")
                if exc:
                    if reason:
                        rejects.extend((q, reason) for q in exc)
                    else:
                        kept.extend(exc)   # legit out-and-back
                exc, shadow = [], []
                frozen = None
                win.append(p)
                trim(p.t)
                kept.append(p)
                prev_in = p
            elif p.t - (exc or shadow)[0].t > cfg.real_move_sec:
                # outlasted the bracket window. Drift with no real speed is
                # still drift however long it wanders (S2's 10-min device~0
                # streaks), and an impossible departure is still impossible
                # even if the return misses the frozen bar (the post-spike
                # fix lands in the dwell zone but >bar from the frozen centre).
                # Edge tests stay OFF here — a real departure looks fast too.
                reason = classify(edges=False) if exc else "drift"
                log_exc(reason or "move")
                if exc:
                    if reason:
                        rejects.extend((q, reason) for q in exc)
                    else:
                        kept.extend(exc)
                exc, shadow = [], []
                frozen = None
                win = deque([p])
                trim(p.t)
                kept.append(p)
                prev_in = p
            else:
                exc.append(p)
            continue

        if flag is not None:
            pre_flagged.append(p)
            continue
        a = anchor()
        if a is not None and _m(p.lat, p.lon, a[0], a[1]) > a[2]:
            frozen = a
            exc = [p]
            shadow = [q for q in pre_flagged
                      if _m(q.lat, q.lon, a[0], a[1]) > a[2]]
            pre_flagged = []
            continue
        win.append(p)
        trim(p.t)
        kept.append(p)
        prev_in = p
        pre_flagged = []

    unresolved = len(exc)
    if exc or shadow:
        log_exc("unresolved")
        kept.extend(exc)   # end of data: conservative keep

    return DespikeResult(kept, rejects, unresolved, exc_log)
