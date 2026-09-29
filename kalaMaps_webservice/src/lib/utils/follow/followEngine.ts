// Follow engine: the single smoothing primitive for camera following.
//
// Design (time-buffered page + dumb VM animator):
// the camera NEVER chases raw fixes. Instead, fixes go into a timestamped buffer
// and the camera samples that buffer at `clock - lag`. The lag means the camera
// trails slightly behind the latest fix, which:
//   - turns abrupt fixes into smooth motion (we always interpolate between two
//     known points, never extrapolate),
//   - is rate-adaptive: lag grows with the observed inter-fix interval, so 0.2 Hz
//     sparse data glides instead of snapping, while 60 Hz replay barely lags,
//   - degrades gracefully: when the stream stops, the sample time eventually
//     reaches the last fix and the camera comes to rest on it.
//
// This module owns NO map and NO stores. It is a pure function of (buffer, time).
// Consumers (live /map, /trip-replay) own their clock and feed it the sample time.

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
	course?: number; // resolved heading (interpolated or derived); undefined if unknown
	speed: number; // km/h
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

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

/** Half-window of smoothedFix in wall-clock ms; callers scale it by the playback rate. */
export const PLAYBACK_SMOOTH_WALL_MS = 500;

/**
 * Camera target over a known track: the mean track position over
 * [ts − halfMs, ts + halfMs], with course and speed at ts. The window is centred,
 * so on a straight at constant speed the result is the position at ts; at a corner
 * it lies inside the path's convex hull over the window. Before the first and after
 * the last fix the end positions hold.
 */
export function smoothedFix(samples: FollowFix[], ts: number, halfMs: number): FollowSample | null {
	const at = interpolateFix(samples, ts);
	const n = samples.length;
	if (!at || n < 2 || !(halfMs > 0)) return at;
	const a = ts - halfMs,
		b = ts + halfMs;
	const first = samples[0],
		last = samples[n - 1];
	let lat = 0,
		lng = 0;
	const hold = (p: FollowFix, d: number) => {
		if (d > 0) {
			lat += p.lat * d;
			lng += p.lng * d;
		}
	};
	hold(first, Math.min(b, first.ts) - a);
	hold(last, b - Math.max(a, last.ts));
	for (let i = a > first.ts ? floorIndex(samples, a) : 0; i < n - 1 && samples[i].ts < b; i++) {
		const p = samples[i],
			q = samples[i + 1];
		const s0 = Math.max(a, p.ts),
			s1 = Math.min(b, q.ts);
		if (s1 <= s0) continue;
		const t = ((s0 + s1) / 2 - p.ts) / (q.ts - p.ts);
		lat += (p.lat + (q.lat - p.lat) * t) * (s1 - s0);
		lng += (p.lng + (q.lng - p.lng) * t) * (s1 - s0);
	}
	return { ...at, latitude: lat / (b - a), longitude: lng / (b - a) };
}

export class FollowEngine {
	// Tunables — adaptive lag = clamp(meanDt * K, MIN, MAX).
	private static readonly LAG_MIN_MS = 250;
	private static readonly LAG_MAX_MS = 7500;
	private static readonly LAG_K = 1.75;
	private static readonly DT_EMA_ALPHA = 0.1; // smooth abrupt rate shifts
	private static readonly MAX_BUFFER_MS = 30_000;

	private buf: FollowFix[] = [];
	private dtEmaMs = 0;

	/** Append a fix. Ignores out-of-order/duplicate timestamps and stationary repeats. */
	push(fix: FollowFix): void {
		const last = this.buf[this.buf.length - 1];
		if (last) {
			if (fix.ts <= last.ts) return; // out of order / dup time
			if (fix.lat === last.lat && fix.lng === last.lng) return; // not moved → don't pollute dt/buffer
			const dt = fix.ts - last.ts;
			this.dtEmaMs = this.dtEmaMs
				? (1 - FollowEngine.DT_EMA_ALPHA) * this.dtEmaMs + FollowEngine.DT_EMA_ALPHA * dt
				: dt;
		}
		this.buf.push(fix);
		const cutoff = fix.ts - FollowEngine.MAX_BUFFER_MS;
		while (this.buf.length > 2 && this.buf[0].ts < cutoff) this.buf.shift();
	}

	/** Recommended trailing lag for the live clock (ms). */
	get lagMs(): number {
		return clamp(
			this.dtEmaMs * FollowEngine.LAG_K,
			FollowEngine.LAG_MIN_MS,
			FollowEngine.LAG_MAX_MS
		);
	}

	/** Camera target at sample time `ts` (caller's clock). Null if no data. */
	sampleAt(ts: number): FollowSample | null {
		return interpolateFix(this.buf, ts);
	}

	/** Drop all history — call on follow start/stop and device switch. */
	reset(): void {
		this.buf = [];
		this.dtEmaMs = 0;
	}

	get hasData(): boolean {
		return this.buf.length > 0;
	}

	get latest(): FollowFix | null {
		return this.buf[this.buf.length - 1] ?? null;
	}
}
