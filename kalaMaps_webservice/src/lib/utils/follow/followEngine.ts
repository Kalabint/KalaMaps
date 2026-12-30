// Follow engine: the single smoothing primitive for camera following.
//
// Design (time-buffered page + dumb VM animator):
// the camera NEVER chases raw fixes. Fixes go into a buffer at their own fix times
// and the camera samples that buffer at a clock which trails the feed by what the
// feed needs (flybyPlayback): it
//   - turns abrupt fixes into smooth motion (we always interpolate between two
//     known points, never extrapolate),
//   - learns how late and in what batches fixes arrive, from differences only, so
//     a wrong device clock does not matter,
//   - degrades gracefully: when the stream stops, the sample reaches the last fix
//     and the camera comes to rest on it,
//   - runs evenly over pairs: a fix that follows the one before it much sooner
//     than the feed's usual spacing (pairBelow) is a place to rest on while it is
//     the newest, and no point of the way once the next regular fix is there. Run
//     through, its stretch would be driven in milliseconds and the rest stood out.
//
// This module owns NO map and NO stores.
// Consumers (live /map, /tripshare) push fixes and ask once a frame.

import { createPlayback, pairBelow, type PlaybackOptions } from '$lib/utils/flybyPlayback';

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
	/** The time of the newest fix the sample has reached: what is drawn behind it ends there. */
	passedTs: number;
	/** The fixes still ahead of the sample. */
	ahead: FollowFix[];
	/** Fixes reached since the frame before. */
	crossed: number;
}

// The speed on screen stays within a quarter of the driven one.
const CLOCK: PlaybackOptions = {
	lagMaxMs: 15_000,
	delayWindowMs: 30_000,
	minRate: 0.8,
	maxRate: 1.2,
	waitAtStart: true,
	// The feed fell silent and is back: to where the vehicle is, not after it at 1.2.
	jumpMs: 10_000
};
/** Fix time and arrival time moving apart by more than this: the device's clock was set. */
const CLOCK_SET_MS = 60_000;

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

	private buf: FollowFix[] = [];
	/** The newest fix where it repeats the last buffered place. */
	private still: FollowFix | null = null;
	private clock = createPlayback(CLOCK);
	private arrivedAt = 0;
	private sampledTs = Infinity;
	/** The time of the newest fix that is not the second of a pair. */
	private regularTs = 0;

	/**
	 * Take the fixes of one update, at their own times. Repeats and late ones are
	 * ignored. The first update of a session counts with its newest fix only, so
	 * that a follow starts where the device is and tells nothing about the feed.
	 */
	push(input: FollowFix | FollowFix[], arrivedAt = Date.now()): void {
		const fixes = (Array.isArray(input) ? [...input] : [input]).sort((a, b) => a.ts - b.ts);
		let newest = this.still ?? this.latest;
		const last = fixes[fixes.length - 1];
		if (!last) return;
		if (
			newest &&
			last.ts !== newest.ts &&
			Math.abs(last.ts - newest.ts - (arrivedAt - this.arrivedAt)) > CLOCK_SET_MS
		) {
			this.reset();
			newest = null;
		}
		if (!newest) {
			this.buf = [last];
			this.regularTs = last.ts;
			this.clock.seed([{ t: last.ts, x: 0, kmh: 0 }]);
			this.arrivedAt = arrivedAt;
			return;
		}
		for (const fix of fixes) {
			if (fix.ts <= newest.ts) continue;
			newest = fix;
			this.arrivedAt = arrivedAt;
			this.clock.push({ t: fix.ts, x: 0, kmh: 0 }, arrivedAt);
			this.take(fix);
		}
	}

	private take(fix: FollowFix): void {
		const spacing = this.clock.spacingMs;
		if (fix.ts - this.regularTs >= pairBelow(spacing)) {
			this.dropPairs(fix, spacing);
			this.regularTs = fix.ts;
		}
		this.append(fix);
	}

	/** Take the pair's later fixes off the way, now that `next` says where it goes on. */
	private dropPairs(next: FollowFix, spacing: number): void {
		const newest = this.still ?? this.latest!;
		if (newest.ts <= this.regularTs) return;
		// The sample is past the regular one: it would be put back.
		if (this.sampledTs !== Infinity && this.sampledTs > this.regularTs) return;
		// A stand follows: the pair's place is where the driving ended.
		if (next.ts - this.regularTs > 2 * spacing && samePlace(next, newest)) return;
		if (this.still && this.still.ts > this.regularTs) this.still = null;
		while (this.latest!.ts > this.regularTs) this.buf.pop();
	}

	// A standing device adds nothing to the buffer: it would push the driving out of
	// it. Its last repeat joins when it moves on, so the way starts at that time.
	private append(fix: FollowFix): void {
		if (samePlace(fix, this.latest!)) {
			this.still = fix;
			return;
		}
		if (this.still) this.buf.push(this.still);
		this.still = null;
		this.buf.push(fix);
		const cutoff = fix.ts - FollowEngine.MAX_BUFFER_MS;
		while (this.buf.length > 2 && this.buf[0].ts < cutoff) this.buf.shift();
	}

	/** How far the clock trails the feed beyond its quickest delivery (ms). */
	get lagMs(): number {
		return this.clock.lagMs;
	}

	/** The sample for the frame at local time `now`; null if no data. */
	step(now: number): FollowStep | null {
		const at = this.clock.sample(now);
		const sample = at && this.sampleAt(at.t);
		if (!at || !sample) return null;
		const ts = at.t;
		// At rest on the newest fix: after a long stand, or a long silence, the last
		// course of the driving must not turn the map.
		const moved = this.latest!.ts;
		const reported = this.still?.ts ?? moved;
		if (
			ts >= moved &&
			(reported - moved > FollowEngine.MAX_BUFFER_MS ||
				now - this.arrivedAt > FollowEngine.MAX_BUFFER_MS)
		)
			sample.course = undefined;
		const ahead = this.buf.filter((f) => f.ts > ts);
		const passed =
			this.still && ts >= this.still.ts ? this.still : this.buf[this.buf.length - ahead.length - 1];
		const crossed = this.buf.filter((f) => f.ts > this.sampledTs && f.ts <= ts).length;
		this.sampledTs = ts;
		return { sample, ts, passedTs: passed?.ts ?? ts, ahead, crossed };
	}

	/**
	 * Camera target at sample time `ts` (the device's clock). Null if no data. It has
	 * a course only while the device covers ground: one that lies still can report a
	 * driving speed and a course, and that must not turn the map.
	 */
	sampleAt(ts: number): FollowSample | null {
		const sample = interpolateFix(this.buf, ts);
		if (sample && !this.coversGround(ts)) sample.course = undefined;
		return sample;
	}

	// A standing device adds nothing to the buffer (append), so old driving stays in
	// it: the latest fix has to be recent too.
	private coversGround(ts: number): boolean {
		const last = this.latest;
		if (!last || ts - last.ts > FollowEngine.MAX_BUFFER_MS) return false;
		return this.buf.some((f) => metresBetween(f, last) >= FollowEngine.MOVED_M);
	}

	/** Drop all history — call on follow start/stop and device switch. */
	reset(): void {
		this.buf = [];
		this.still = null;
		this.clock.reset();
		this.sampledTs = Infinity;
	}

	get hasData(): boolean {
		return this.buf.length > 0;
	}

	/** The newest buffered fix. */
	get latest(): FollowFix | null {
		return this.buf[this.buf.length - 1] ?? null;
	}
}
