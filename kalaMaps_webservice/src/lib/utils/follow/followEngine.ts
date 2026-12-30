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
//     that delivers late is not slow.
//   - What the next fix says otherwise is worked off by at most a fifth of the
//     speed on top or below, over longer if it needs to. The icon never goes
//     back: too far ahead it slows or stands.
//   - No jumps: a long way is run in a moment.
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
/** Further behind than this it is another place, and the icon may turn back to it. */
const ELSEWHERE_M = 1000;
/** A frame this long after the one before is the first of a hidden page's return: it moves nothing. */
const PAUSE_MS = 1000;
/** Fix time and arrival time moving apart by more than this: the device's clock was set. */
const CLOCK_SET_MS = 60_000;
/** A forecast's way further than this from the fix, or at more than this angle, is not its road. */
const WAY_OFF_M = 25;
const WAY_ANGLE = 60;

const samePlace = (a: FollowFix, b: FollowFix) => a.lat === b.lat && a.lng === b.lng;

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
	private steppedAt: number | null = null;
	/** The speed of a catch-up under way, m/ms; 0 without one. */
	private catching = 0;
	private passedTs = -Infinity;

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
			if (this.drawn) this.catching = -1;
		}
		if (this.buf.length) {
			if (last.ts <= this.heardTs) return;
			// The first fix was too old to run on from: its way is run, not crept after.
			if (!this.gaps.length && this.drawn && this.stale) this.catching = -1;
			this.gaps.push(last.ts - this.heardTs);
			if (this.gaps.length > 16) this.gaps.shift();
			for (const fix of fixes) if (fix.ts > this.heardTs) this.take(fix);
		} else this.buf = [{ ...last, at: last.ts, paired: false }];
		this.heardTs = last.ts;
		this.arrivedAt = arrivedAt;
		this.delays.push(arrivedAt - last.ts);
		if (this.delays.length > 30) this.delays.shift();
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
		const cutoff = fix.ts - FollowEngine.MAX_BUFFER_MS;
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
		this.way = way;
		this.wayKmh = kmh;
	}

	/** Put the sample at its place at the next step, without the way there. */
	jump(): void {
		this.drawn = null;
		this.catching = 0;
		this.head = null;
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
		// Before the second update tells the spacing, a fresh fix may be one of a slow feed.
		const spacing = this.gaps.length ? this.spacingMs : this.stale ? 0 : RUN_MAX_MS;
		const h = Math.min(spacing, RUN_MAX_MS) / 1000;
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
		return { n, from, v, braking, run, rest: full + h };
	}

	/** Only one fix is known and it arrived long after it was taken: a stored place. */
	private get stale(): boolean {
		return this.delays[0] >= RUN_MAX_MS;
	}

	/** The point `metres` on from the newest fix, and the direction there. */
	private along(from: Point, metres: number): { point: Point; head: Point | null } {
		const n = this.buf[this.buf.length - 1];
		const course = this.courseOfNewest();
		const rad = course === undefined ? undefined : (course * Math.PI) / 180;
		const straight: Point | null = rad === undefined ? null : [Math.sin(rad), Math.cos(rad)];
		if (this.way.length > 1) {
			const on = this.onWay(n, course, metres);
			if (on) return on;
		}
		if (!straight) return { point: from, head: null };
		return {
			point: [from[0] + straight[0] * metres, from[1] + straight[1] * metres],
			head: straight
		};
	}

	/** `along` on the forecast's way, at the fix's own distance beside it. */
	private onWay(n: FollowFix, course: number | undefined, metres: number) {
		const here: [number, number] = [n.lng, n.lat];
		const { first, offM } = projectOnto(here, this.way);
		if (offM > WAY_OFF_M || first < 1 || first >= this.way.length) return null;
		const a = this.xy(this.way[first - 1][1], this.way[first - 1][0]);
		let to = this.xy(this.way[first][1], this.way[first][0]);
		const from = this.xy(n.lat, n.lng);
		const length = Math.hypot(to[0] - a[0], to[1] - a[1]) || 1;
		let head: Point = [(to[0] - a[0]) / length, (to[1] - a[1]) / length];
		if (course !== undefined) {
			const bearing = (Math.atan2(head[0], head[1]) * 180) / Math.PI;
			if (Math.abs(((bearing - course + 540) % 360) - 180) > WAY_ANGLE) return null;
		}
		const t = (from[0] - a[0]) * head[0] + (from[1] - a[1]) * head[1];
		let at: Point = [a[0] + head[0] * t, a[1] + head[1] * t];
		const beside: Point = [from[0] - at[0], from[1] - at[1]];
		let left = metres;
		const usual = this.wayKmh[first - 1];
		for (let i = first; ; i++) {
			const d = Math.hypot(to[0] - at[0], to[1] - at[1]);
			if (d > 0) head = [(to[0] - at[0]) / d, (to[1] - at[1]) / d];
			// Where earlier drives brake, the same time covers less of the way. The device
			// itself may not: no more comes off than a correction could make up.
			const share = usual > 0 ? Math.min(1, this.wayKmh[i - 1] / usual / WAY_SLOWER) : 1;
			const pace = Math.max(1 - CORRECT_SPEED, share);
			if (left * pace <= d || i + 1 >= this.way.length) {
				left *= pace;
				break;
			}
			left -= d / pace;
			at = to;
			to = this.xy(this.way[i + 1][1], this.way[i + 1][0]);
		}
		const point: Point = [at[0] + head[0] * left + beside[0], at[1] + head[1] * left + beside[1]];
		return { point, head };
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

		const { n, from, v, braking, run, rest } = this.runOn();
		const least = Math.min(...this.delays);
		const made =
			Math.max(0, Math.min(least, LATENCY_MAX_MS)) * Math.max(0, 1 - least / OWN_CLOCK_MS);
		const age = (now - least + made - n.at) / 1000;
		const since = (now - this.arrivedAt) / 1000;
		const { t, metres } = run(age, since);
		const target = this.along(from, metres);
		if (target.head) this.head = target.head;
		const s = frame / 1000;
		if (this.drawn) this.approach(target.point, metres - run(age - s, since - s).metres, v, frame);
		else this.drawn = target.point;
		const drawn = this.drawn!;

		const speed = Math.max(0, v + braking * t) * 3.6;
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
		const dx = target.point[0] - drawn[0];
		const dy = target.point[1] - drawn[1];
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

	/** Move the drawn point toward the target, which itself went `own` metres this frame. */
	private approach(target: Point, own: number, v: number, frame: number): void {
		const drawn = this.drawn!;
		const ex = target[0] - drawn[0];
		const ey = target[1] - drawn[1];
		const off = Math.hypot(ex, ey);
		const spacing = this.spacingMs;
		const head = this.head;
		const forward = head ? ex * head[0] + ey * head[1] : off;
		const long = 2 * Math.max(v, 5) * (spacing / 1000) + 40;
		if (this.catching < 0) this.catching = off / CATCH_MS;
		else if (!this.catching && off > long && (forward > 0 || off > ELSEWHERE_M))
			this.catching = off / CATCH_MS;
		if (this.catching) {
			const go = Math.min(off, this.catching * frame);
			if (off > 0) this.drawn = [drawn[0] + (ex / off) * go, drawn[1] + (ey / off) * go];
			if (off - go < Math.max(v, 5)) this.catching = 0;
			return;
		}
		const over = spacing * CORRECT_SHARE;
		const late = forward > own ? Math.min(over, BEHIND_MS) : over;
		const k = 1 - Math.exp(-frame / Math.max(late, CORRECT_MIN_MS));
		if (!head) {
			this.drawn = [drawn[0] + ex * k, drawn[1] + ey * k];
			return;
		}
		// Ahead of the target it slows or stands, never backwards; sideways it closes in.
		// Either way by a part of the speed only, or the correction would show as a surge.
		// The floor is for a device that stands: on a moving one it would be a surge.
		const floor = CORRECT_SPEED_MIN * Math.max(0, 1 - v / CORRECT_SPEED_MIN);
		const most = Math.max(CORRECT_SPEED * v, floor) * (frame / 1000);
		const cx = ex - forward * head[0];
		const cy = ey - forward * head[1];
		// Along and sideways together: a bend adds nothing to the speed on screen.
		const wanted = (forward - own) * k;
		const fit = Math.min(1, most / (Math.hypot(wanted, Math.hypot(cx, cy) * k) || 1));
		const go = Math.max(0, own + wanted * fit);
		this.drawn = [drawn[0] + go * head[0] + cx * k * fit, drawn[1] + go * head[1] + cy * k * fit];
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
		this.way = [];
		this.jump();
		this.steppedAt = null;
		this.passedTs = -Infinity;
	}

	get hasData(): boolean {
		return this.buf.length > 0;
	}

	/** The newest fix taken. */
	get latest(): FollowFix | null {
		return this.buf[this.buf.length - 1] ?? null;
	}
}
