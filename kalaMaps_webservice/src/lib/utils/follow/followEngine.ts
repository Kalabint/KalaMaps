// Follow engine: where a live device is now.
//
// The decision (docs/design/live-position.md): the icon shows now, not some
// seconds ago. A clock that trails the feed far enough to interpolate between
// known fixes glides, and leaves the received positions ahead of the icon by
// what the feed needs; do not bring it back.
//
//   - A fix that arrives is where the icon goes.
//   - Between fixes it runs on from the newest one at its speed, along the
//     forecast's way where one fits, else on its heading. At a steady speed the
//     speed on screen stays within a quarter of the driven one, at any spacing
//     up to 5 s; nothing may cut the run-on short of that. It is shortened only
//     by the braking the last fixes show, by stretches of the forecast that are
//     driven much slower, and by an even slowing to rest once the next update is
//     overdue. Overdue counts from the last arrival, not from the fix: a feed
//     that delivers late is not slow. Along a way the run-on is laid out for the
//     longest recent silence between arrivals: a feed in bursts is not overdue.
//   - The icon moves along a line: the received fixes up to the newest, from
//     there the way or the heading.
//   - Along the line, what the next fix says otherwise is worked off by at most
//     a fifth of the speed on top or below, over longer if it needs to. The icon
//     never goes back: too far ahead it slows or stands.
//   - Across the line it is pulled in by a damped spring, at any speed: within a
//     second where it is clearly off, slowly while the offset is within what the
//     line itself is unsure of, so that noise does not swing it.
//   - No jumps: a long way is run in a moment, along the line. After a hidden
//     page or a lost socket the fixes in between can come after the newest one
//     (fill): the icon waits a moment for them. Over a hole in the line, or a way
//     too long to be seen going by, it glides straight.
//
// Only fix times and arrival times are compared with each other and with now, so
// a device with a wrong clock needs no rule of its own.
//
// This module owns NO map and NO stores. One engine per device: what draws the
// device (markers, follow camera) asks it once a frame.

import { usualSpacing, pairBelow } from '$lib/utils/follow/feedSpacing';
import { projectOnto } from '$lib/utils/flybyCorridor';

export interface FollowFix {
	ts: number; // epoch ms (live) or path-time ms (replay) — caller's clock
	lat: number;
	lng: number;
	course?: number; // GPS heading 0–360; 0/undefined → derived from motion
	speed?: number; // km/h
}

export interface FollowSample {
	latitude: number;
	longitude: number;
	course?: number; // resolved heading (interpolated or derived); undefined if unknown or, live, standing
	speed: number; // km/h
}

/** One frame of a live follow. */
export interface FollowStep {
	sample: FollowSample;
	/** The time the sample is at, on the device's clock. */
	ts: number;
	/** The time of the newest fix that does not lie ahead: what is drawn behind the sample ends there. */
	passedTs: number;
	/** The fixes still ahead of the sample: it has not reached them yet. */
	ahead: FollowFix[];
	/** Fixes reached since the frame before. */
	crossed: number;
	/** Nothing moves the sample until a fix arrives. */
	settled: boolean;
}

/** `at`: the time its place is taken to hold at; `paired`: the second of a pair. */
type Buffered = FollowFix & { at: number; paired: boolean };

/** Metres east and north of (0, 0), on the plane of the newest fix's latitude. */
type Point = [number, number];

const M_PER_DEG = 111_195;
/** The longest spacing the run-on is laid out for, however rarely the feed sends. */
const RUN_MAX_MS = 5000;
/** How many silences between arrivals are remembered. */
const SILENCES = 32;
/** A silence this long is a hidden page or a lost socket, not the feed's way of sending. */
const LOST_MS = 15_000;
/** Past the usual spacing, how late an update may be before the slowing starts: a share of
 *  the spacing, at most this many seconds. */
const LATE_SHARE = 0.25;
const LATE_MAX_S = 0.5;
/** What a correction adds to the speed or takes off it, as a share of it. */
const CORRECT_SPEED = 0.2;
/** The speed a standing icon closes a gap with, m/s; gone once the device does that speed. */
const CORRECT_SPEED_MIN = 2;
/** A forecast's stretch driven slower than this share of the speed at the fix is braking. */
const WAY_SLOWER = 0.75;
/** The braking is read over at least this long, so that one reading does not decide. */
const BRAKE_OVER_MS = 2500;
/** The most of the feed's steady delay that is made up for: more may be the device's clock. */
const LATENCY_MAX_MS = 1500;
/** A delay this large is no delay but a clock of its own: nothing is made up for. */
const OWN_CLOCK_MS = 60_000;
/** A correction is spread so that this share of the usual spacing takes most of it off. */
const CORRECT_SHARE = 0.5;
const CORRECT_MIN_MS = 250;
/** Behind, the correction is spread no longer than this: the newest fix is not to lie ahead. */
const BEHIND_MS = 1000;
/** A long way to make up is run in this time. */
const CATCH_MS = 2000;
/** The longest way run along the line: more rushes past unreadably, and is crossed straight. */
const RUN_AT_LENGTH_M = 2000;
/** A stretch between two fixes this long in time and space is a hole in the line. */
const HOLE_MS = 10_000;
const HOLE_M = 100;
/** How long the icon waits for the fixes of a hole, and how long after a gap they are expected. */
const WAIT_MS = 1500;
const EXPECT_MS = 5000;
/** The longest way kept for an icon that has not run it yet. */
const KEEP_MS = 5 * 60_000;
/** Further behind than this it is another place, and the icon may turn back to it. */
const ELSEWHERE_M = 1000;
/** A frame this long after the one before is the first of a hidden page's return: it moves nothing. */
const PAUSE_MS = 1000;
/** Fix time and arrival time moving apart by more than this: the device's clock was set. */
const CLOCK_SET_MS = 60_000;
/** The stiffness of the spring across the line, 1/s: nine tenths of a clear error are gone
 *  in 0.8 s; an offset the line is unsure of is followed at the slow end. */
const ACROSS = 5;
const ACROSS_SLOW = 0.6;
/** How unsure the line is, m: the scatter of a fix, and this share of the way past the newest. */
const SCATTER_M = 3;
const GUESS = 0.05;
/** The line under the icon is read through its points this far to each side. */
const ROUND_M = 8;
/** Fixes closer than this to each other are no stretch of the line: scatter has no direction. */
const LINE_STEP_M = 3;
/** Two ways this close under the icon are one road there. */
const SAME_ROAD_M = 5;
/** Turning faster than this, rad/s, is read as less and less of a steady turn. */
const TURN_SHARP = 0.3;
/** A turn is read over at least this long, and the run-on straightens out in this time. */
const TURN_READ_S = 3;
const TURN_OUT_S = 8;
const TURN_STEP_S = 0.5;
const TURN_STEPS = 16;
/** A forecast's way further than this from the fix, or at more than this angle, is not its road. */
const WAY_OFF_M = 25;
const WAY_ANGLE = 60;

const samePlace = (a: FollowFix, b: FollowFix) => a.lat === b.lat && a.lng === b.lng;

const gap = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The place `s` metres along `line`, and the direction there; both ends run on. */
function pointAt(line: Point[], s: number): { point: Point; dir: Point } {
	let i = 1;
	let d = gap(line[0], line[1]);
	while (i < line.length - 1 && s > d) {
		s -= d;
		d = gap(line[i], line[++i]);
	}
	const a = line[i - 1];
	const dir: Point = [(line[i][0] - a[0]) / (d || 1), (line[i][1] - a[1]) / (d || 1)];
	return { point: [a[0] + dir[0] * s, a[1] + dir[1] * s], dir };
}

/** The place on `line` at `s`, rounded off: a vertex out of place is no swing. */
function through(line: Point[], s: number): Point {
	const [a, b, c] = [-ROUND_M, 0, ROUND_M].map((d) => pointAt(line, s + d).point);
	return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
}

/** How far along `line` the place nearest to `p` is, among the stretches that lead `way`. */
function arcOf(line: Point[], p: Point, way: Point | null): number {
	let best = Infinity;
	let arc = 0;
	let before = 0;
	for (let i = 1; i < line.length; i++) {
		const [a, b] = [line[i - 1], line[i]];
		const d = gap(a, b);
		if (!d) continue;
		const dir = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
		let t = (p[0] - a[0]) * dir[0] + (p[1] - a[1]) * dir[1];
		if (i > 1) t = Math.max(0, t);
		if (i < line.length - 1) t = Math.min(d, t);
		// A line that doubles back has two places side by side: the one going our way counts.
		const against = way && dir[0] * way[0] + dir[1] * way[1] < 0 ? 1e6 : 0;
		const off = Math.hypot(p[0] - a[0] - dir[0] * t, p[1] - a[1] - dir[1] * t) + against;
		if (off < best) {
			best = off;
			arc = before + t;
		}
		before += d;
	}
	return arc;
}

/** Clockwise-from-north bearing between two lat/lng points. */
export function bearingBetween(
	lat1: number,
	lng1: number,
	lat2: number,
	lng2: number
): number | undefined {
	const mPerDegLng = Math.cos((lat1 * Math.PI) / 180);
	const e = (lng2 - lng1) * mPerDegLng;
	const n = lat2 - lat1;
	if (e === 0 && n === 0) return undefined; // no movement → no heading
	return (Math.atan2(e, n) * (180 / Math.PI) + 360) % 360;
}

/** Shortest-path interpolation between two angles (degrees), result in [0,360). */
export function lerpAngleDeg(a: number, b: number, t: number): number {
	const diff = ((b - a + 540) % 360) - 180;
	return (a + diff * t + 360) % 360;
}

/** Metres between two fixes, flat earth: for distances of a street's length. */
function metresBetween(a: FollowFix, b: FollowFix): number {
	const e = (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180);
	return Math.hypot(e, b.lat - a.lat) * 111_195;
}

/**
 * Resolve a heading at fraction `t` along segment a→b. Prefer real GPS course
 * (interpolated angle-aware between the two fixes for a continuous, non-stepping
 * heading); fall back to whichever endpoint has a course, then to the segment's
 * geometric bearing when course is missing or a flat 0 (some protocols, e.g.
 * osmand, report course=0 even while moving).
 */
function resolveCourse(a: FollowFix, b: FollowFix, t: number): number | undefined {
	const ca = typeof a.course === 'number' && a.course !== 0 ? a.course : undefined;
	const cb = typeof b.course === 'number' && b.course !== 0 ? b.course : undefined;
	if (ca !== undefined && cb !== undefined) return lerpAngleDeg(ca, cb, t);
	if (ca !== undefined) return ca;
	if (cb !== undefined) return cb;
	return bearingBetween(a.lat, a.lng, b.lat, b.lng);
}

/**
 * Pure interpolation over a time-sorted buffer. Returns the sample at `ts`,
 * clamping to the buffer ends. Shared by live and replay so both follow with the
 * exact same math. Returns null only for an empty buffer.
 */
export function interpolateFix(samples: FollowFix[], ts: number): FollowSample | null {
	const n = samples.length;
	if (n === 0) return null;

	if (n === 1) {
		const s = samples[0];
		return { latitude: s.lat, longitude: s.lng, course: s.course, speed: s.speed ?? 0 };
	}
	if (ts <= samples[0].ts) {
		const a = samples[0],
			b = samples[1];
		return {
			latitude: a.lat,
			longitude: a.lng,
			course: resolveCourse(a, b, 0),
			speed: a.speed ?? 0
		};
	}
	if (ts >= samples[n - 1].ts) {
		const a = samples[n - 2],
			b = samples[n - 1];
		return {
			latitude: b.lat,
			longitude: b.lng,
			course: resolveCourse(a, b, 1),
			speed: b.speed ?? 0
		};
	}

	const lo = floorIndex(samples, ts);
	const a = samples[lo],
		b = samples[lo + 1];
	const span = b.ts - a.ts;
	const t = span > 0 ? (ts - a.ts) / span : 0;
	return {
		latitude: a.lat + (b.lat - a.lat) * t,
		longitude: a.lng + (b.lng - a.lng) * t,
		course: resolveCourse(a, b, t),
		speed: (a.speed ?? 0) + ((b.speed ?? 0) - (a.speed ?? 0)) * t
	};
}

/** Largest i in [0, n - 2] with samples[i].ts <= ts; ts >= samples[0].ts. */
function floorIndex(samples: FollowFix[], ts: number): number {
	let lo = 0,
		hi = samples.length - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (samples[mid].ts <= ts) lo = mid;
		else hi = mid;
	}
	return lo;
}

export class FollowEngine {
	private static readonly MAX_BUFFER_MS = 30_000;
	private static readonly MOVED_M = 25; // beyond the scatter of a device lying still

	private buf: Buffered[] = [];
	/** Between the newest fixes of successive updates, ms of fix time. */
	private gaps: number[] = [];
	/** Arrival less fix time of the newest fix of each update. */
	private delays: number[] = [];
	/** Between the arrivals of successive updates, ms of the page's clock. */
	private silences: number[] = [];
	private arrivedAt = 0;
	/** The newest fix time heard; a pair's second holds its place later than its own time. */
	private heardTs = 0;
	private way: [number, number][] = [];
	/** The usual speed on each stretch of `way`, km/h. */
	private wayKmh: readonly number[] = [];

	private drawn: Point | null = null;
	/** The plane's east scale, kept while `drawn` is held in it. */
	private kx = 1;
	/** The way the drawn point moves, as a unit vector. */
	private head: Point | null = null;
	/** The direction of the line under the drawn point. */
	private dir: Point | null = null;
	/** The speed across the line, m/s: the spring's own. */
	private drift: Point = [0, 0];
	private steppedAt: number | null = null;
	/** The speed of a catch-up under way, m/ms; 0 without one. */
	private catching = 0;
	private passedTs = -Infinity;
	/** The newest fix the icon was up with: what is newer is still to be run. */
	private reachedTs = -Infinity;
	/** How long the icon has waited for the fixes of a hole. */
	private waitedMs = 0;
	/** While above 0, fixes missed are on their way (expectFill). */
	private expectMs = 0;

	/**
	 * Take the fixes of one update, at their own times. Repeats and late ones are
	 * ignored. The first update counts with its newest fix only.
	 */
	push(input: FollowFix | FollowFix[], arrivedAt = Date.now()): void {
		const fixes = (Array.isArray(input) ? [...input] : [input]).sort((a, b) => a.ts - b.ts);
		const last = fixes[fixes.length - 1];
		if (!last) return;
		if (
			this.buf.length &&
			last.ts !== this.heardTs &&
			Math.abs(last.ts - this.heardTs - (arrivedAt - this.arrivedAt)) > CLOCK_SET_MS
		) {
			// Another clock, or a long hole: the feed is learnt anew and the way there run.
			this.buf = [];
			this.gaps = [];
			this.delays = [];
			this.silences = [];
			if (this.drawn) this.catching = -1;
		}
		if (this.buf.length) {
			if (last.ts <= this.heardTs) return;
			// The first fix was too old to run on from: its way is run, not crept after.
			if (!this.gaps.length && this.drawn && this.stale) this.catching = -1;
			this.gaps.push(last.ts - this.heardTs);
			if (this.gaps.length > 16) this.gaps.shift();
			if (arrivedAt - this.arrivedAt < LOST_MS) this.silences.push(arrivedAt - this.arrivedAt);
			if (this.silences.length > SILENCES) this.silences.shift();
			for (const fix of fixes) if (fix.ts > this.heardTs) this.take(fix);
		} else this.buf = [{ ...last, at: last.ts, paired: false }];
		this.heardTs = last.ts;
		this.arrivedAt = arrivedAt;
		this.delays.push(arrivedAt - last.ts);
		if (this.delays.length > 30) this.delays.shift();
	}

	/** The page was away or the feed lost: the fixes in between are being asked for. */
	expectFill(): void {
		this.expectMs = EXPECT_MS;
	}

	/**
	 * Fixes of a while the feed was away, older than the newest taken: they are
	 * the way there, and say nothing of the feed.
	 */
	fill(fixes: FollowFix[]): void {
		if (!this.buf.length) return;
		const held = new Set(this.buf.map((f) => f.ts));
		for (const fix of fixes)
			if (fix.ts < this.heardTs && fix.ts >= this.heardTs - KEEP_MS && !held.has(fix.ts)) {
				held.add(fix.ts);
				this.buf.push({ ...fix, at: fix.ts, paired: false });
			}
		this.buf.sort((a, b) => a.ts - b.ts);
	}

	/** Whether the line from the icon to the newest fix jumps a stretch nothing is known of. */
	private holed(): boolean {
		let ts = this.reachedTs;
		let [x, y] = this.drawn!;
		for (const f of this.buf) {
			if (f.ts <= this.reachedTs) continue;
			const p = this.xy(f.lat, f.lng);
			if (f.ts - ts > HOLE_MS && gap([x, y], p) > HOLE_M) return true;
			ts = f.ts;
			[x, y] = p;
		}
		return false;
	}

	/**
	 * A tracker can write a second record right after its regular one, already at
	 * the next place: that place holds one record interval after the regular one,
	 * and the next regular fix takes over from it.
	 */
	private take(fix: FollowFix): void {
		let i = this.buf.length - 1;
		while (i > 0 && this.buf[i].paired) i--;
		const regular = this.buf[i];
		const record = this.recordMs;
		const paired = fix.ts - regular.ts < pairBelow(record);
		const at = paired && !samePlace(fix, regular) ? regular.at + record : fix.ts;
		if (!paired) this.buf.length = i + 1;
		this.buf.push({ ...fix, at, paired });
		// What the icon has not run yet is kept: a hidden page draws nothing.
		let cutoff = fix.ts - FollowEngine.MAX_BUFFER_MS;
		if (this.reachedTs > -Infinity)
			cutoff = Math.max(fix.ts - KEEP_MS, Math.min(cutoff, this.reachedTs));
		while (this.buf.length > 2 && this.buf[0].ts < cutoff) this.buf.shift();
	}

	/** The usual time between two records, which an update can hold several of. */
	private get recordMs(): number {
		const gaps = this.buf.slice(1).map((f, i) => f.ts - this.buf[i].ts);
		return usualSpacing(gaps) || this.spacingMs;
	}

	/** The feed's usual time between two updates, on the device's clock; 0 before two. */
	get spacingMs(): number {
		return usualSpacing(this.gaps);
	}

	/** The forecast's way ahead of the device, [lng, lat]; empty where there is none. */
	setWay(way: [number, number][], kmh: readonly number[] = []): void {
		if (this.holdsWay(way)) return;
		this.way = way;
		this.wayKmh = kmh;
	}

	/**
	 * The line under the icon does not swing: a way that leaves the old one behind
	 * the icon, or none at all, is not taken while the newest fix still fits the old.
	 */
	private holdsWay(next: [number, number][]): boolean {
		const n = this.buf[this.buf.length - 1];
		const icon = this.place;
		if (!n || !icon || this.way.length < 2) return false;
		const off = projectOnto([n.lng, n.lat], this.way).offM;
		const other = next.length < 2 ? Infinity : projectOnto([n.lng, n.lat], next).offM;
		if (off > WAY_OFF_M || off > other + SAME_ROAD_M) return false;
		if (projectOnto(icon, this.way).offM > SAME_ROAD_M) return false;
		return next.length < 2 || projectOnto(icon, next).offM > SAME_ROAD_M;
	}

	/** Put the sample at its place at the next step, without the way there. */
	jump(): void {
		this.drawn = null;
		this.catching = 0;
		this.head = null;
		this.dir = null;
		this.drift = [0, 0];
	}

	/** Where the sample was last, [lng, lat]. */
	get place(): [number, number] | null {
		return this.drawn && [this.drawn[0] / this.kx / M_PER_DEG, this.drawn[1] / M_PER_DEG];
	}

	private xy(lat: number, lng: number): Point {
		return [lng * this.kx * M_PER_DEG, lat * M_PER_DEG];
	}

	/** Where the device is taken to be `ageS` after its newest fix held, and how it moves there. */
	private runOn() {
		const n = this.buf[this.buf.length - 1];
		const from = this.xy(n.lat, n.lng);
		let kmh = n.speed;
		if (kmh === undefined) {
			const p = this.buf[this.buf.length - 2];
			const dt = p ? (n.ts - p.ts) / 1000 : 0;
			kmh = dt >= 0.5 ? (metresBetween(p, n) / dt) * 3.6 : 0;
		}
		const v = kmh / 3.6;
		let braking = 0;
		for (let i = this.buf.length - 2; i >= 0; i--) {
			const p = this.buf[i];
			if (n.ts - p.ts < BRAKE_OVER_MS && i > 0) continue;
			const dt = (n.ts - p.ts) / 1000;
			if (dt > 0 && dt < 10 && p.speed !== undefined) braking = Math.min(0, v - p.speed / 3.6) / dt;
			break;
		}
		const course = this.courseOfNewest();
		const way = this.way.length > 1 ? this.onWay(n, course) : null;
		// Before the second update tells the spacing, a fresh fix may be one of a slow feed.
		const spacing = this.gaps.length ? this.spacingMs : this.stale ? 0 : RUN_MAX_MS;
		// A feed in bursts is silent for longer than its records are apart. Only a way
		// holds the longer run: straight on it would carry past a missed corner.
		const awaited = way ? Math.max(spacing, ...this.silences) : spacing;
		const h = Math.min(awaited, RUN_MAX_MS) / 1000;
		const full = h + Math.min(LATE_MAX_S, h * LATE_SHARE);
		const run = (ageS: number, sinceS: number) => {
			// Full pace until the next update is overdue, then evenly to rest over one spacing.
			const overdue = Math.max(0, sinceS - full);
			const late = Math.min(overdue, h);
			// A pair's place holds later than its record: until then the device is short of it.
			const least = n.paired ? Math.min(0, ageS) : 0;
			const e = h <= 0 ? 0 : Math.max(least, ageS - overdue + late - (late * late) / (2 * h));
			const t = braking < 0 ? Math.min(e, v / -braking) : e;
			return { t, metres: v * t + (braking * t * t) / 2 };
		};
		return { n, from, v, braking, course, way, run, rest: full + h };
	}

	/** Only one fix is known and it arrived long after it was taken: a stored place. */
	private get stale(): boolean {
		return this.delays[0] >= RUN_MAX_MS;
	}

	/**
	 * The line the icon moves on, how far along it the device is taken to be,
	 * `metres` past the newest fix, and the direction there.
	 */
	private lineTo(
		from: Point,
		metres: number,
		course: number | undefined,
		way: ReturnType<FollowEngine['onWay']>
	) {
		const line = [from];
		for (let i = this.buf.length - 2; i >= 0; i--) {
			const p = this.xy(this.buf[i].lat, this.buf[i].lng);
			if (gap(p, line[0]) >= LINE_STEP_M) line.unshift(p);
		}
		let at = 0;
		for (let i = 1; i < line.length; i++) at += gap(line[i - 1], line[i]);
		const n = this.buf[this.buf.length - 1];
		const rad = course === undefined ? undefined : (course * Math.PI) / 180;
		let head: Point | null = rad === undefined ? null : [Math.sin(rad), Math.cos(rad)];
		let on = metres;
		if (way) {
			line.push(...way.ahead);
			({ head, metres: on } = way.cover(metres));
		} else if (head) {
			const turned = this.turned(n, from, head, metres);
			line.push(...turned.ahead);
			head = turned.head;
		}
		return { line, at: at + on, newest: at, head };
	}

	/**
	 * The run-on without a way: where the last fixes turn steadily it turns with
	 * them and straightens out; from the newest fix on, on the newest course.
	 */
	private turned(n: FollowFix, from: Point, head: Point, metres: number) {
		let rate = 0;
		const v = (n.speed ?? 0) / 3.6;
		for (let i = this.buf.length - 2; i >= 0 && n.course && v > 1; i--) {
			const p = this.buf[i];
			const dt = (n.ts - p.ts) / 1000;
			if (dt < TURN_READ_S && i > 0) continue;
			if (dt > 0 && dt < 2 * RUN_MAX_MS * 1e-3 && p.course)
				rate = (((((n.course - p.course + 540) % 360) - 180) / dt) * Math.PI) / 180;
			break;
		}
		// A sharp turn is a corner and not a bend: it is not carried on.
		rate /= 1 + (rate / TURN_SHARP) ** 2;
		if (!rate) return { ahead: [[from[0] + head[0], from[1] + head[1]] as Point], head };
		const start = Math.atan2(head[0], head[1]);
		const ahead: Point[] = [];
		let point = from;
		let dir = head;
		for (let i = 0; i < TURN_STEPS; i++) {
			const t = (i + 0.5) * TURN_STEP_S;
			const rad = start + rate * TURN_OUT_S * (1 - Math.exp(-t / TURN_OUT_S));
			const next: Point = [Math.sin(rad), Math.cos(rad)];
			if (i * TURN_STEP_S * v <= metres) dir = next;
			point = [point[0] + next[0] * v * TURN_STEP_S, point[1] + next[1] * v * TURN_STEP_S];
			ahead.push(point);
		}
		return { ahead, head: dir };
	}

	/**
	 * The forecast's way from the newest fix on, at the fix's own distance beside
	 * it; `cover` tells how much of it `metres` of the run-on reach, and the
	 * direction there. Null where no way fits.
	 */
	private onWay(n: FollowFix, course: number | undefined) {
		const here: [number, number] = [n.lng, n.lat];
		const projected = projectOnto(here, this.way);
		// A way that starts at the fix may start a step past it: its first stretch holds.
		const first = Math.max(1, projected.first);
		if (projected.offM > WAY_OFF_M || first >= this.way.length) return null;
		const a = this.xy(this.way[first - 1][1], this.way[first - 1][0]);
		const b = this.xy(this.way[first][1], this.way[first][0]);
		const length = gap(a, b) || 1;
		const head: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
		if (course !== undefined) {
			const bearing = (Math.atan2(head[0], head[1]) * 180) / Math.PI;
			if (Math.abs(((bearing - course + 540) % 360) - 180) > WAY_ANGLE) return null;
		}
		const from = this.xy(n.lat, n.lng);
		const t = (from[0] - a[0]) * head[0] + (from[1] - a[1]) * head[1];
		const beside: Point = [from[0] - a[0] - head[0] * t, from[1] - a[1] - head[1] * t];
		const ahead = this.way.slice(first).map(([lng, lat]): Point => {
			const p = this.xy(lat, lng);
			return [p[0] + beside[0], p[1] + beside[1]];
		});
		const cover = (metres: number) => {
			let dir = head;
			let at = from;
			let left = metres;
			let covered = 0;
			for (let i = 0; i < ahead.length; i++) {
				const d = gap(at, ahead[i]);
				if (d > 0) dir = [(ahead[i][0] - at[0]) / d, (ahead[i][1] - at[1]) / d];
				// Where earlier drives brake, the same time covers less of the way. The device
				// itself may not: no more comes off than a correction could make up.
				const k = first + i;
				const usual = this.wayKmh[first - 1];
				const share = usual > 0 ? Math.min(1, this.wayKmh[k - 1] / usual / WAY_SLOWER) : 1;
				const pace = Math.max(1 - CORRECT_SPEED, share);
				if (left * pace <= d || i + 1 >= ahead.length) {
					covered += left * pace;
					break;
				}
				left -= d / pace;
				covered += d;
				at = ahead[i];
			}
			return { head: dir, metres: covered };
		};
		return { ahead, cover };
	}

	private courseOfNewest(): number | undefined {
		const n = this.buf[this.buf.length - 1];
		// Some protocols, osmand among them, report course 0 while moving.
		if (n.course) return n.course;
		for (let i = this.buf.length - 2; i >= 0; i--) {
			const p = this.buf[i];
			const bearing = bearingBetween(p.lat, p.lng, n.lat, n.lng);
			if (bearing !== undefined) return bearing;
		}
		return undefined;
	}

	/** The sample for the frame at local time `now`; null if no data. */
	step(now: number): FollowStep | null {
		if (!this.buf.length) return null;
		const newest = this.buf[this.buf.length - 1];
		const kx = Math.cos((newest.lat * Math.PI) / 180);
		if (this.drawn) this.drawn = [(this.drawn[0] / this.kx) * kx, this.drawn[1]];
		this.kx = kx;
		const dt = this.steppedAt === null ? 0 : now - this.steppedAt;
		this.steppedAt = now;
		const frame = dt > PAUSE_MS ? 0 : Math.max(0, dt);

		const { n, from, v, braking, course: heading, way, run, rest } = this.runOn();
		const least = Math.min(...this.delays);
		const made =
			Math.max(0, Math.min(least, LATENCY_MAX_MS)) * Math.max(0, 1 - least / OWN_CLOCK_MS);
		const age = (now - least + made - n.at) / 1000;
		const since = (now - this.arrivedAt) / 1000;
		const { t, metres } = run(age, since);
		const { line, at, newest: newestAt, head } = this.lineTo(from, metres, heading, way);
		const target = line.length > 1 ? pointAt(line, at).point : from;
		if (head) this.head = head;
		const s = frame / 1000;
		if (this.drawn)
			this.approach(line, at, newestAt, target, metres - run(age - s, since - s).metres, v, frame);
		else this.drawn = target;
		const drawn = this.drawn!;

		const speed = Math.max(0, v + braking * t) * 3.6;
		// Up with the newest fix: neither catching up nor waiting to.
		if (!this.catching && !this.waitedMs && gap(drawn, target) <= this.longM(v))
			this.reachedTs = newest.ts;
		const course =
			this.coversGround() && now - this.arrivedAt <= FollowEngine.MAX_BUFFER_MS && this.head
				? ((Math.atan2(this.head[0], this.head[1]) * 180) / Math.PI + 360) % 360
				: undefined;

		let i = this.buf.length - 1;
		if (this.head)
			for (; i > 0; i--) {
				const p = this.xy(this.buf[i].lat, this.buf[i].lng);
				const lies = (p[0] - drawn[0]) * this.head[0] + (p[1] - drawn[1]) * this.head[1];
				if (lies <= 1) break;
			}
		const ahead = this.buf.slice(i + 1);
		const passedTs = this.buf[i].ts;
		const crossed = this.buf.filter((f) => f.ts > this.passedTs && f.ts <= passedTs).length;
		const first = this.passedTs === -Infinity;
		this.passedTs = passedTs;
		const dx = target[0] - drawn[0];
		const dy = target[1] - drawn[1];
		const off = Math.hypot(dx, dy);
		// Short of where a device stands, the icon still has to get there.
		const closing = !!this.head && dx * this.head[0] + dy * this.head[1] > 0.5;
		return {
			sample: {
				latitude: drawn[1] / M_PER_DEG,
				longitude: drawn[0] / kx / M_PER_DEG,
				course,
				speed
			},
			ts: ahead.length ? passedTs : n.at + t * 1000,
			passedTs,
			ahead,
			crossed: first ? 0 : crossed,
			// Past the run-on, or standing, and there: nothing is left to move.
			settled:
				(v === 0 || since > rest) && (off < 0.5 || (v === 0 && this.catching === 0 && !closing))
		};
	}

	/**
	 * Move the drawn point: along the line toward `at`, where the target itself
	 * went `own` metres this frame, and across it onto the line.
	 */
	private approach(
		line: Point[],
		at: number,
		newestAt: number,
		target: Point,
		own: number,
		v: number,
		frame: number
	): void {
		const drawn = this.drawn!;
		const off = gap(drawn, target);
		const spacing = this.spacingMs;
		if (line.length < 2) line = [drawn, target];
		let here = arcOf(line, drawn, this.dir ?? this.head);
		// At a corner the nearest place can lie behind the icon: it counts from abreast,
		// or the spring across would pull it back.
		const corner = pointAt(line, here);
		here += Math.max(
			0,
			(drawn[0] - corner.point[0]) * corner.dir[0] + (drawn[1] - corner.point[1]) * corner.dir[1]
		);
		const { point: base, dir } = pointAt(line, here);
		const forward = at - here;
		const long = this.longM(v);
		this.expectMs -= frame;
		// Far beside the line is a long way too: the spring would fly it.
		const behind =
			this.catching < 0 || forward > long || off > ELSEWHERE_M || gap(drawn, base) > long;
		if (this.catching <= 0 && behind) {
			// The fixes in between may be on their way: rather wait than cut across.
			if (this.expectMs > 0 && this.waitedMs < WAIT_MS && this.holed()) {
				this.waitedMs += frame;
				this.drift = [0, 0];
				return;
			}
			this.catching = Math.max(off, forward) / CATCH_MS;
		}
		this.waitedMs = 0;
		// Straight where the line does not reach back to the icon, or is too long to run.
		if (
			this.catching &&
			(gap(drawn, base) > WAY_OFF_M || this.catching * CATCH_MS > RUN_AT_LENGTH_M)
		) {
			const go = Math.min(off, this.catching * frame);
			if (off > 0)
				this.drawn = [
					drawn[0] + ((target[0] - drawn[0]) / off) * go,
					drawn[1] + ((target[1] - drawn[1]) / off) * go
				];
			if (off - go < Math.max(v, 5)) this.catching = 0;
			return;
		}
		let go: number;
		if (this.catching) {
			go = Math.max(0, Math.min(forward, this.catching * frame));
			if (forward - go < Math.max(v, 5)) this.catching = 0;
		} else {
			const over = spacing * CORRECT_SHARE;
			const late = forward > own ? Math.min(over, BEHIND_MS) : over;
			const k = 1 - Math.exp(-frame / Math.max(late, CORRECT_MIN_MS));
			// Ahead of the target it slows or stands, never backwards; by a part of the
			// speed only, or the correction would show as a surge. The floor is for a
			// device that stands: on a moving one it would be a surge.
			const floor = CORRECT_SPEED_MIN * Math.max(0, 1 - v / CORRECT_SPEED_MIN);
			const most = Math.max(CORRECT_SPEED * v, floor) * (frame / 1000);
			go = Math.max(0, own + Math.max(-most, Math.min(most, (forward - own) * k)));
		}
		// Across the line: a critically damped spring, so it starts without a step. It is
		// the stiffer, the clearer the offset is against what the line is unsure of.
		const under = through(line, here);
		const lag = (drawn[0] - under[0]) * dir[0] + (drawn[1] - under[1]) * dir[1];
		const across: Point = [drawn[0] - under[0] - lag * dir[0], drawn[1] - under[1] - lag * dir[1]];
		const error = across[0] ** 2 + across[1] ** 2;
		const unsure = (SCATTER_M + GUESS * Math.max(0, here - newestAt)) ** 2;
		const stiff = ACROSS_SLOW + ((ACROSS - ACROSS_SLOW) * error) / (error + unsure);
		const lengthwise = this.drift[0] * dir[0] + this.drift[1] * dir[1];
		const dt = frame / 1000;
		const fade = Math.exp(-stiff * dt);
		const next = through(line, here + go);
		const beside: Point = [0, 0];
		for (const i of [0, 1] as const) {
			const drift = this.drift[i] - lengthwise * dir[i];
			const pull = (drift + stiff * across[i]) * dt;
			beside[i] = (across[i] + pull) * fade;
			this.drift[i] = (drift - stiff * pull) * fade;
		}
		// The offset along the line is left alone: the spring takes nothing back.
		this.drawn = [next[0] + lag * dir[0] + beside[0], next[1] + lag * dir[1] + beside[1]];
		this.dir = pointAt(line, here + go).dir;
	}

	/** Further off than this is a long way, run in a moment and not by the correction. */
	private longM(v: number): number {
		return 2 * Math.max(v, 5) * (this.spacingMs / 1000) + 40;
	}

	// Old driving stays in the buffer while a device stands: its repeats push it out.
	private coversGround(): boolean {
		const last = this.buf[this.buf.length - 1];
		return this.buf.some((f) => metresBetween(f, last) >= FollowEngine.MOVED_M);
	}

	/** Drop all history. */
	reset(): void {
		this.buf = [];
		this.gaps = [];
		this.delays = [];
		this.silences = [];
		this.way = [];
		this.jump();
		this.steppedAt = null;
		this.passedTs = -Infinity;
		this.reachedTs = -Infinity;
		this.waitedMs = 0;
		this.expectMs = 0;
	}

	get hasData(): boolean {
		return this.buf.length > 0;
	}

	/** The newest fix taken. */
	get latest(): FollowFix | null {
		return this.buf[this.buf.length - 1] ?? null;
	}
}
