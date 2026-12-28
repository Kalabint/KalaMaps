"""
Pruner algorithm core: the two-state machine and the nested dither chain,
adapted to the service: emit kind-tagged points and assign the two LOD axes per the
data-plane contract (docs/design/contracts.md).

Two outputs per kept point:
  - kind:    0 = movement, 1 = dwell keepalive bead, 2 = ignition switch only (SWITCH)
  - d_log2: log2(distance_m) of the coarsest DISTANCE tier the point survives
    (15 = 32768 m coarsest .. 3 = 8 m finest — HIGH is coarse)
  - t_log2: tier key of the coarsest TIME cadence a bead satisfies (movement = None)

The robust machine and the distance dither chain are corpus-validated.
The TIME chain for t_log2 is the one piece without an
experiment behind it — same chained construction,
T instead of D.
"""

from __future__ import annotations

import math
import random
from bisect import bisect_left, bisect_right, insort
from collections import deque
from dataclasses import dataclass
from typing import NamedTuple


class Point(NamedTuple):
    id: int
    t: float  # epoch seconds
    lon: float
    lat: float
    speed: float  # km/h (converted from DB knots ×1.852 at the loader/source)
    acc: float = 0.0  # reported accuracy metres (0 = absent) — despike's P0
    ign: bool | None = None  # None: the fix does not report ignition


_R = 6371008.8  # matches PostGIS ST_DistanceSphere


def haversine(a: Point, b: Point) -> float:
    p1, p2 = math.radians(a.lat), math.radians(b.lat)
    dphi = math.radians(b.lat - a.lat)
    dlmb = math.radians(b.lon - a.lon)
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return _R * 2 * math.asin(math.sqrt(h))


def _m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return _R * 2 * math.asin(math.sqrt(x))


def _median(v):
    """statistics.median of an already sorted list, same arithmetic."""
    n = len(v)
    i = n // 2
    return v[i] if n % 2 else (v[i - 1] + v[i]) / 2


def _within(v, centre, half):
    return bisect_right(v, centre + half) - bisect_left(v, centre - half)


class _Window:
    """The machine's trailing window: the fixes in arrival order, plus their latitudes,
    longitudes and speeds kept sorted, so a median costs a lookup instead of a sort."""

    def __init__(self, first: Point):
        self.points = deque([first])
        self.lats, self.lons, self.speeds = [first.lat], [first.lon], [first.speed]

    def __len__(self):
        return len(self.points)

    def append(self, p: Point):
        self.points.append(p)
        insort(self.lats, p.lat)
        insort(self.lons, p.lon)
        insort(self.speeds, p.speed)

    def popleft(self):
        p = self.points.popleft()
        del self.lats[bisect_left(self.lats, p.lat)]
        del self.lons[bisect_left(self.lons, p.lon)]
        del self.speeds[bisect_left(self.speeds, p.speed)]

    def centre(self):
        return _median(self.lats), _median(self.lons)

    def speed(self):
        return _median(self.speeds)

    def scatter(self, clat, clon, floor):
        """max(floor, median distance of the window's fixes from (clat, clon)).

        Most standing windows lie within `floor`, which needs no distance at all: a fix
        within 0.7 * floor of the centre in latitude and in longitude is within floor of it,
        and when more than half the window is, so is the median. The sorted lists give a
        lower bound of that number. Otherwise every distance is computed."""
        n = len(self.points)
        dlat = math.degrees(0.7 * floor / _R)
        cos = math.cos(math.radians(clat))
        if cos > 0.01:
            both = _within(self.lats, clat, dlat) + _within(self.lons, clon, dlat / cos) - n
            if both > n // 2:
                return floor
        d = sorted(_m(p.lat, p.lon, clat, clon) for p in self.points)
        return max(floor, _median(d))

    def all_within(self, clat, clon, radius):
        """max(distance from (clat, clon)) < radius, ending at the first fix outside."""
        return all(_m(p.lat, p.lon, clat, clon) < radius for p in self.points)


@dataclass
class RobustConfig:
    # The L8 (finest) base pass uses the validated reference config —
    # except exit_budget_m, which the reference ships as inf. Finite here: with inf, the ONLY
    # dwell exit is the speed-median gate, so SUSTAINED SLOW movement (a slow climb
    # at about 1 km/h, under the 2.778 gate) re-anchors forever and emits nothing —
    # a phone on a slow climb on foot walked some 800 m and km_pruned kept a
    # long void the map bridged as a straight line. The budget is jitter-immune
    # by construction: a fix back inside the frozen bar refills it instantly
    # (calm_sec 0), so scatter that COMES BACK never exhausts it — only drift that
    # doesn't. inf restores the reference semantics (see the moved test in prune()).
    decimate_m: float = 8.0
    min_scatter_m: float = 8.0
    confirm_k: float = 4.0
    persist_sec: float = 300.0
    exit_budget_m: float = 50.0
    calm_sec: float = 0.0
    freeze_exit_ref: bool = True
    sustained_speed: bool = True
    confident_calm: bool = True
    settle_sec: float = 60.0
    window_sec: float = 180.0
    speed_gate_kmh: float = 2.778
    keepalive_sec: float = 3840.0  # ~64 min = the finest tier's T
    # Gap-close keep: when a fix arrives more than keepalive_sec after the previous
    # raw fix, also keep that previous fix (the last one before the silence). The
    # keepalive above only fires when a fix arrives, so without this the stretch of
    # dropped fixes runs across the silence and closes on the first fix after it, and
    # a value note (value_notes.py) would put the extremes before the silence at the
    # wrong end of it. Off by default; the pruner turns it on with the notes column.
    gap_close_keep: bool = False
    # A fix under this speed beside one at or over it is the edge of a stand and is kept
    # (see prune()): a car at a light does not move, so distance alone keeps no standing
    # fix. Not speed_gate_kmh, which is about leaving a dwell. 0 = off.
    stand_kmh: float = 1.0
    # The following fix makes an edge only when it comes within this: a pruner band reads
    # no further past its end (pruner.HORIZON_S), so batch and bands decide alike.
    stand_next_s: float = 300.0
    # The first fix after an ignition change that lasts this long is kept (see
    # _switches): without it a short stop leaves nothing with the ignition off. The
    # drives cut on the same figure (RESTART_S, the webservice's storage/pulse.ts).
    # At most pruner.HORIZON_S, so batch and bands decide alike. 0 = off.
    ignition_hold_s: float = 60.0


# Kept.kind of a fix that only the ignition rule keeps: outside the distance chain.
SWITCH = 2


# kept point: (Point, kind, represented) — kind 0=movement 1=bead 2=SWITCH; represented =
# input fixes this keep stands for (decimated points since the previous keep)
class Kept(NamedTuple):
    p: Point
    kind: int
    represented: int = 0


def _switches(points, hold_s, silence_s) -> list[Point]:
    """The first fix of each stretch of one ignition state that lasts hold_s and differs
    from the stretch before it that did; a shorter one (a restart, a flickering line) is
    no change, nor is the return from it. Fixes without ignition are passed over, so a
    device without it gets none.

    A silence over silence_s starts afresh: a band's context may not reach the state
    before it, and the machine keeps the first fix after it whatever it says."""
    out, held, first = [], None, None  # first: opens a stretch that is not `held`
    last_t = -math.inf
    for p in points:
        if p.ign is None:
            continue
        if p.t - last_t > silence_s:
            if first is not None:
                out.append(first)
            held, first = None, None
        last_t = p.t
        if held is None:
            held = p.ign
        if first is not None and p.ign != first.ign:
            if p.t - first.t >= hold_s:
                out.append(first)
                held = first.ign
            first = None
        if first is None and p.ign != held:
            first = p
    # nothing changes it back within the input, which reaches hold_s past a band's end
    if first is not None:
        out.append(first)
    return out


def prune(points, cfg: RobustConfig) -> list[Kept]:
    """Robust two-state machine. Position-preserving: emits
    only original fixes, tagged movement (0) or keepalive bead (1).

    The edges of a stand (RobustConfig.stand_kmh) are kept as movement: while MOVING
    whatever their distance; while STOPPED only once a start is confirmed (the last
    edge before the pending run and those inside it), so parked noise adds no rows."""
    if not points:
        return []

    out: list[Kept] = [Kept(points[0], 0)]
    last = points[0]
    state = "STOPPED"
    win = _Window(points[0])
    pending: list[int] = []  # indices into points
    reserve = cfg.exit_budget_m
    calm_since = None
    prev = points[0]

    def edge(i):
        """Whether fix i (from 1 on) is the first or last of a stand."""
        if points[i].speed >= cfg.stand_kmh:
            return False
        if points[i - 1].speed >= cfg.stand_kmh:
            return True
        return (
            i + 1 < len(points)
            and points[i + 1].speed >= cfg.stand_kmh
            and points[i + 1].t - points[i].t <= cfg.stand_next_s
        )

    for i, cur in enumerate(points[1:], 1):
        if cfg.gap_close_keep and cur.t - prev.t > cfg.keepalive_sec and last.id != prev.id:
            out.append(Kept(prev, 1 if state == "STOPPED" else 0))
            last = prev
        prev = cur
        if state == "STOPPED":
            win.append(cur)
            while len(win) > 1 and cur.t - win.points[0].t > cfg.window_sec:
                win.popleft()
            clat, clon = win.centre()
            if not pending or not cfg.freeze_exit_ref:
                f_lat, f_lon, f_bar = clat, clon, None  # the bar: computed below if needed
            d = _m(cur.lat, cur.lon, f_lat, f_lon)
            # Displacement from the dwell ANCHOR (the last kept point) against a FIXED
            # bar. The adaptive bar cannot see sustained sub-gate drift: both d (from
            # the TRAILING window median) and scat scale with drift speed, so d/bar is
            # speed-independent (~1/2) and never confirms — the slow climb walked
            # 800 m under it. The anchor does not trail and its bar does not inflate:
            # parked jitter oscillates within it forever (and refills the reserve on
            # every return — jitter comes back), a walker leaves and never returns.
            d_anchor = _m(cur.lat, cur.lon, last.lat, last.lon)
            anchor_bar = cfg.confirm_k * cfg.min_scatter_m

            if cur.t - last.t > cfg.keepalive_sec:
                out.append(Kept(cur, 1))
                last = cur

            active = d_anchor > anchor_bar or (
                cfg.speed_gate_kmh > 0.0 and cur.speed > cfg.speed_gate_kmh
            )
            # A bar is confirm_k times a scatter of at least min_scatter_m, so it is never
            # below anchor_bar: a calm fix within that of the reference needs no scatter.
            if active or d > anchor_bar:
                bar = cfg.confirm_k * win.scatter(clat, clon, cfg.min_scatter_m)
                if f_bar is None:
                    f_bar = bar
                active = active or d > f_bar
            if active:
                calm_since = None
                pending.append(i)
                excess = max(d - bar, d_anchor - anchor_bar)
                if excess > 0:
                    reserve -= min(excess, cfg.exit_budget_m / 2)
                if reserve <= 0 or cur.t - points[pending[0]].t >= cfg.persist_sec:
                    if reserve <= 0 or cfg.speed_gate_kmh <= 0.0:
                        # An exhausted reserve IS the movement verdict: only drift that
                        # never returns inside the frozen bar can drain it (returning
                        # jitter refills instantly via the calm path), so the speed
                        # median must not veto it — that veto made sub-gate hiking
                        # (a slow climb on foot) dwell its way up 800 m emitting nothing:
                        # each persist_sec timeout discarded the pending run and
                        # re-anchored on the walker's drifted window median.
                        moved = True
                    elif cfg.sustained_speed:
                        speeds = sorted(points[j].speed for j in pending)
                        moved = speeds[len(speeds) // 2] > cfg.speed_gate_kmh
                    else:
                        moved = any(points[j].speed > cfg.speed_gate_kmh for j in pending)
                    if moved:
                        # where the car stood before it set off
                        for j in range(pending[0] - 1, 0, -1):
                            if points[j].t <= last.t:
                                break
                            if edge(j):
                                out.append(Kept(points[j], 0))
                                last = points[j]
                                break
                        # from the run's first fix on: a calm fix between two pending
                        # ones can be an edge too
                        held = set(pending)
                        for j in range(pending[0], i + 1):
                            p = points[j]
                            if edge(j) or (
                                j in held and _m(p.lat, p.lon, last.lat, last.lon) > cfg.decimate_m
                            ):
                                out.append(Kept(p, 0))
                                last = p
                        if last.id != cur.id:
                            out.append(Kept(cur, 0))
                            last = cur
                        state = "MOVING"
                        win = _Window(cur)
                        pending = []
                    else:
                        pending = []
                    reserve = cfg.exit_budget_m
            else:
                if calm_since is None:
                    calm_since = cur.t
                quiet = (
                    not cfg.confident_calm
                    or cfg.speed_gate_kmh <= 0.0
                    or win.speed() < cfg.speed_gate_kmh
                )
                if quiet and cur.t - calm_since >= cfg.calm_sec:
                    pending = []
                    reserve = cfg.exit_budget_m
        else:  # MOVING
            if edge(i) or _m(cur.lat, cur.lon, last.lat, last.lon) > cfg.decimate_m:
                out.append(Kept(cur, 0))
                last = cur
            win.append(cur)
            # The window's oldest fix is the newest one at or before cur.t - settle_sec, so the
            # span test asks for settle_sec of history inside the radius whatever the spacing.
            # Dropping every fix older than settle_sec left a long enough span only when a fix
            # lay exactly settle_sec back: 1 Hz integer-second fixes settled, 45/61/90/3600 s
            # or 1.3 s spacing never did (a parked tracker with hourly fixes, stayed MOVING
            # and kept no bead for days; MOVING has no keepalive).
            while len(win) > 1 and cur.t - win.points[1].t >= cfg.settle_sec:
                win.popleft()
            if cur.t - win.points[0].t >= cfg.settle_sec:
                slat, slon = win.centre()
                if win.all_within(slat, slon, cfg.min_scatter_m):
                    if last.id != cur.id:
                        out.append(Kept(cur, 0))
                        last = cur
                    state = "STOPPED"
                    pending = []
                    reserve = cfg.exit_budget_m

    # A fix can be emitted twice in one iteration — a keepalive bead that then
    # confirms a movement onset. Harmless in a plot consumer, but
    # km_pruned is PK'd on (deviceid, id); keep the last occurrence (movement
    # over bead), preserving fixtime order.
    last_idx = {}
    for i, k in enumerate(out):
        last_idx[k.p.id] = i
    kept = [k for i, k in enumerate(out) if last_idx[k.p.id] == i]

    # represented count: input fixes each keep stands for — the run of decimated
    # points since the previous keep. Sum(represented+1) over any range == that
    # range's input-point count, so a consumer reconstructs source density and
    # verifies completeness from km_pruned alone (the legacy plpgsql `skipped_points`,
    # here deterministic — no random representative). NOTE: counted over prune()'s
    # input window; exact per-commit-band counts ride on the batch==incremental rework.
    kind_by_id = {k.p.id: k.kind for k in kept}
    # beside the machine, not inside it: every row it keeps stays as it is
    if cfg.ignition_hold_s > 0:
        for p in _switches(points, cfg.ignition_hold_s, cfg.keepalive_sec):
            kind_by_id.setdefault(p.id, SWITCH)
    out2, skipped = [], 0
    for p in points:
        kind = kind_by_id.get(p.id)
        if kind is None:
            skipped += 1
        else:
            out2.append(Kept(p, kind, skipped))
            skipped = 0
    return out2


def _dither_decimate(pts, D):
    """Coarser tier FROM a finer tier: seeded-dither
    representative per >D bucket. Subset property by construction; deterministic
    because the RNG is seeded from the anchor's id (intrinsic data)."""
    if not pts:
        return []
    out = [pts[0]]
    last = pts[0]
    bucket = []
    for p in pts[1:]:
        bucket.append(p)
        if haversine(p, last) > D:
            pick = random.Random(last.id).choice(bucket)
            out.append(pick)
            last = pick
            bucket = []
    return out


def assign_levels(kept: list[Kept], tiers):
    """Compute (d_log2, t_log2) per kept point from the km_tiers pyramid.

    tiers: list of dicts/rows with keys log2_m, distance_m, time_min. Sorted here
    DESCENDING by log2_m so index 0 = coarsest (largest distance): the key is the
    threshold's exponent, so coarse is the HIGH number.

    Returns dict id -> (d_log2, t_log2). d_log2 is set for every point (the
    coarsest distance tier it survives via the nested dither chain). t_log2 is
    set only for keepalive beads (kind 1), via the analogous time chain;
    movement points get t_log2 = None. A SWITCH point stays out of the chains and
    gets the finest tier, so no coarser zoom gains a dot where a car stands and the
    other points keep their levels. t_log2 carries the tier's DISTANCE key —
    the time ladder repeats 64 min across five tiers, so log2(time_min) is not
    unique and cannot identify a tier.
    """
    tiers = sorted(tiers, key=lambda r: -r["log2_m"])  # 0=coarsest .. -1=finest
    finest = tiers[-1]["log2_m"]
    pts = [k.p for k in kept if k.kind != SWITCH]

    # ── distance chain: every point starts at the finest tier, then each
    # coarser tier decimates the one below; a point's d_log2 ends as the
    # coarsest tier it survives to. Inserting a tier therefore leaves every
    # FINER tier's set untouched — only the insertion point and above change.
    d_log2 = {p.id: finest for p in pts}
    cur = pts
    for tier in reversed(tiers[:-1]):  # finest-1 .. coarsest
        cur = _dither_decimate(cur, tier["distance_m"])
        for p in cur:
            d_log2[p.id] = tier["log2_m"]

    # ── time chain (beads only): the analogous cadence decimation on dwell
    # keepalive beads. base cadence = finest tier's T; a bead's t_log2 is the
    # coarsest tier whose time spacing it satisfies.
    t_log2 = {}
    beads = [k.p for k in kept if k.kind == 1]
    cur_b = beads
    # finest first so every bead gets at least the finest t_log2, then coarsen
    for tier in reversed(tiers):
        T = tier["time_min"] * 60.0
        keep = []
        last_t = None
        for b in cur_b:
            if last_t is None or b.t - last_t >= T:
                keep.append(b)
                last_t = b.t
        for b in keep:
            t_log2[b.id] = tier["log2_m"]
        cur_b = keep

    return {k.p.id: (d_log2.get(k.p.id, finest), t_log2.get(k.p.id)) for k in kept}
