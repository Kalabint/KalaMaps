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

/**
 * Velocity at fix i in degrees per ms (lat, lng): the central difference over its
 * neighbours, capped at the slower adjacent segment's mean speed, so a
 * segment's curve stays near its chord and a stop is reached at zero speed.
 */
function fixVelocity(s: FollowFix[], i: number): [number, number] {
	const a = s[Math.max(0, i - 1)],
		b = s[Math.min(s.length - 1, i + 1)];
	const dt = b.ts - a.ts;
	if (dt <= 0) return [0, 0];
	const kx = Math.cos((s[i].lat * Math.PI) / 180);
	const vLat = (b.lat - a.lat) / dt,
		vLng = (b.lng - a.lng) / dt;
	let cap = Infinity;
	for (let k = Math.max(0, i - 1); k <= Math.min(s.length - 2, i); k++) {
		const p = s[k],
			q = s[k + 1],
			d = q.ts - p.ts;
		cap = Math.min(cap, d > 0 ? Math.hypot(q.lat - p.lat, (q.lng - p.lng) * kx) / d : 0);
	}
	const speed = Math.hypot(vLat, vLng * kx);
	const f = speed > cap ? cap / speed : 1;
	return [vLat * f, vLng * f];
}

/**
 * Cubic Hermite in time on segment i at ts, with fixVelocity at both ends: position
 * and its derivative per unit segment fraction. Null outside [samples[i].ts,
 * samples[i + 1].ts) or on a zero-length segment.
 */
function hermite(
	samples: FollowFix[],
	i: number,
	ts: number
): { lat: number; lng: number; vLat: number; vLng: number } | null {
	const p = samples[i],
		q = samples[i + 1];
	if (!q || q.ts <= p.ts || ts < p.ts || ts >= q.ts) return null;
	const dt = q.ts - p.ts;
	const u = (ts - p.ts) / dt,
		u2 = u * u,
		u3 = u2 * u;
	const [aLat, aLng] = fixVelocity(samples, i);
	const [bLat, bLng] = fixVelocity(samples, i + 1);
	const w = [2 * u3 - 3 * u2 + 1, u3 - 2 * u2 + u, -2 * u3 + 3 * u2, u3 - u2];
	const d = [6 * u2 - 6 * u, 3 * u2 - 4 * u + 1, -6 * u2 + 6 * u, 3 * u2 - 2 * u];
	const mix = (h: number[], x0: number, m0: number, x1: number, m1: number) =>
		h[0] * x0 + h[1] * dt * m0 + h[2] * x1 + h[3] * dt * m1;
	return {
		lat: mix(w, p.lat, aLat, q.lat, bLat),
		lng: mix(w, p.lng, aLng, q.lng, bLng),
		vLat: mix(d, p.lat, aLat, q.lat, bLat),
		vLng: mix(d, p.lng, aLng, q.lng, bLng)
	};
}

/**
 * Position at ts on a C1 curve through the fixes (see hermite). Passes through every
 * fix at its timestamp; `i` is the segment start fix, clamped to the segment's ends
 * outside it.
 */
export function splinePoint(
	samples: FollowFix[],
	i: number,
	ts: number
): { lat: number; lng: number } {
	const h = hermite(samples, i, ts);
	if (h) return { lat: h.lat, lng: h.lng };
	const p = samples[i],
		q = samples[i + 1];
	return q && ts >= q.ts ? { lat: q.lat, lng: q.lng } : { lat: p.lat, lng: p.lng };
}

/** interpolateFix with position and course from the spline: course is the curve's
 *  direction of motion, the fix course only where the curve is at rest. */
export function splineFix(samples: FollowFix[], ts: number): FollowSample | null {
	const at = interpolateFix(samples, ts);
	const n = samples.length;
	if (!at || n < 2 || ts <= samples[0].ts || ts >= samples[n - 1].ts) return at;
	const h = hermite(samples, floorIndex(samples, ts), ts);
	if (!h) return at;
	return {
		...at,
		latitude: h.lat,
		longitude: h.lng,
		course: bearingBetween(h.lat, h.lng, h.lat + h.vLat, h.lng + h.vLng) ?? at.course
	};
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
