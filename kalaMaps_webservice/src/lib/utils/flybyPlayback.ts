/**
 * Plays a stream of live fixes back as a smooth cursor, sampled once per frame.
 *
 * Fixes arrive when the network delivers them, not when the device took them:
 * in bursts, a few seconds apart, or after a gap. The cursor must not follow
 * arrival, so it is sampled at a point in device time that trails the stream:
 *
 *  - Clock. Device fix time maps to local time as local = a + b * fixTime. The
 *    arrival of a fix is that line plus a delay that is never negative, so the
 *    line is the lower edge of the (fix time, arrival) points: b is fitted on
 *    their lower convex hull and a is the smallest offset left under it. That
 *    stays right when fixes come in bursts (the newest of a burst has no delay)
 *    and when the device clock does not run at real time (a clock at 0.8x
 *    gives b = 1.25).
 *  - Lag. The sample time is local now minus a lag that covers the largest
 *    recent delay plus one fix spacing: the fix after the sample has then
 *    already arrived, so the sample is always between two known fixes. It grows
 *    at once and shrinks slowly, and is bounded to [LAG_MIN_MS, LAG_MAX_MS].
 *  - Playhead. The sample time is not used raw: a playhead in device time moves
 *    toward it at 1 + deficit / SERVO_TAU_MS of the nominal rate, kept within
 *    [MIN_RATE, CATCHUP_RATE]. It never moves backwards, never passes the
 *    newest fix (the cursor holds there, no extrapolation) and after a gap
 *    catches up at a bounded rate instead of sprinting. With catchUpMs it
 *    never leaves a stretch out: far behind, it runs through it in CATCH_MS.
 *
 * Pure: arrival and now are arguments, so it runs under vitest.
 */

export interface PlaybackFix {
	/** Device fix time, epoch ms. */
	t: number;
	/** Distance on the axis, km. */
	x: number;
	kmh: number;
}

export interface PlaybackSample {
	/** The device time the cursor is at. */
	t: number;
	x: number;
	kmh: number;
	/** The cursor is at the newest fix and nothing more will move it until a fix arrives. */
	settled: boolean;
	lagMs: number;
}

/** Bounds on the lag, ms: below the first a fix spacing runs dry; above the second the cursor is too far behind. */
export const LAG_MIN_MS = 150;
export const LAG_MAX_MS = 10_000;
/** Fastest the playhead may catch up, as a multiple of device time. */
export const CATCHUP_RATE = 1.5;
/** Slowest it moves when it is ahead of its target. */
export const MIN_RATE = 0.5;
/** Time constant of the playhead's pull toward the sample time, device ms. */
export const SERVO_TAU_MS = 2000;
/** A playhead further behind its target than this jumps to within it: a tab left in the background, not a gap. */
export const MAX_DEFICIT_MS = 30_000;
/** Observations older than this (local ms) leave the clock fit. */
export const FIT_WINDOW_MS = 120_000;
/** The clock rate is fitted only over at least this span of device time; before it b = 1. */
export const FIT_MIN_SPAN_MS = 15_000;
/** Window of the largest-delay estimate, local ms. */
export const DELAY_WINDOW_MS = 20_000;
/** The lag shrinks by at most this much per ms of local time. */
export const LAG_DOWN_RATE = 0.05;
/** Bounds on the fitted b: a device clock outside them is not a clock. */
const B_MIN = 0.25;
const B_MAX = 4;
const MAX_OBS = 256;
const MAX_FIXES = 2000;
const SPACING_N = 16;
/** The time a cursor far behind takes to reach its sample time, local ms (catchUpMs). */
export const CATCH_MS = 2000;
/** The most one frame moves such a cursor on, local ms. */
const CATCH_STEP_MS = 100;
/** A frame this long after the one before is the first of a hidden page's return: it moves nothing. */
const PAUSE_MS = 1000;
/** A gap under this share of the usual spacing, and under PAIR_MAX_MS, makes a pair: a
 *  second record a tracker writes right after its regular one. */
const PAIR_SHARE = 0.25;
/** Fixes further apart are never a pair: after long gaps the usual spacing is that of a
 *  stand, and the driving that follows keeps every fix. */
const PAIR_MAX_MS = 1000;

/** Two fixes closer in time than this are a pair, in a feed of this usual spacing. */
export const pairBelow = (spacingMs: number): number =>
	Math.min(PAIR_MAX_MS, PAIR_SHARE * spacingMs);

/** The median of the gaps that are not a pair's own, told by the upper quartile, which
 *  stays a regular gap while up to three in four are pairs; 0 without gaps. */
function usualSpacing(gaps: number[]): number {
	if (!gaps.length) return 0;
	gaps.sort((p, q) => p - q);
	const min = pairBelow(gaps[Math.floor(0.75 * gaps.length)]);
	const regular = gaps.filter((g) => g >= min);
	return regular[regular.length >> 1];
}

/** A consumer's own bounds; the defaults are the fly-by's. */
export interface PlaybackOptions {
	lagMaxMs?: number;
	delayWindowMs?: number;
	minRate?: number;
	maxRate?: number;
	/** A cursor still on the first fix rests there until that fix is due, not creeping ahead. */
	waitAtStart?: boolean;
	/** A cursor further behind its sample time than this runs there in CATCH_MS. */
	catchUpMs?: number;
}

export interface Playback {
	/** A live fix, with the local time (ms, any monotonic clock) it arrived at. */
	push(fix: PlaybackFix, arrivalMs: number): void;
	/** The cursor may go on to `t` without a fix there. */
	runOn(t: number): void;
	/** History: joins the buffer for interpolation, does not touch the clock fit. */
	seed(fixes: readonly PlaybackFix[]): void;
	/** The cursor at local time `nowMs` (same clock as the arrivals); null before any fix. */
	sample(nowMs: number): PlaybackSample | null;
	reset(): void;
	readonly lagMs: number;
	/** The feed's usual time between two fixes, on the device's clock; 0 before two live ones. */
	readonly spacingMs: number;
	/** The fitted clock: local = a + b * (fix time - t0), relative to the first live fix. */
	readonly model: { a: number; b: number };
}

/**
 * Slope of the lower convex hull of points: the median of its edge slopes,
 * weighted by their length in u. The hull's end points are often a delayed
 * point of a burst; a fit through all its vertices tilts toward them, the
 * weighted median does not.
 */
function hullSlope(pts: { u: number; w: number }[]): number | null {
	const s = [...pts].sort((p, q) => p.u - q.u || p.w - q.w);
	const hull: { u: number; w: number }[] = [];
	for (const p of s) {
		while (hull.length >= 2) {
			const a = hull[hull.length - 2];
			const b = hull[hull.length - 1];
			if ((b.u - a.u) * (p.w - a.w) - (b.w - a.w) * (p.u - a.u) <= 0) hull.pop();
			else break;
		}
		hull.push(p);
	}
	const edges: { k: number; len: number }[] = [];
	for (let i = 1; i < hull.length; i++) {
		const len = hull[i].u - hull[i - 1].u;
		if (len > 0) edges.push({ k: (hull[i].w - hull[i - 1].w) / len, len });
	}
	if (!edges.length) return null;
	edges.sort((p, q) => p.k - q.k);
	const half = edges.reduce((m, e) => m + e.len, 0) / 2;
	let run = 0;
	for (const e of edges) {
		run += e.len;
		if (run >= half) return e.k;
	}
	return edges[edges.length - 1].k;
}

export function createPlayback({
	lagMaxMs = LAG_MAX_MS,
	delayWindowMs = DELAY_WINDOW_MS,
	minRate = MIN_RATE,
	maxRate = CATCHUP_RATE,
	waitAtStart = false,
	catchUpMs = Infinity
}: PlaybackOptions = {}): Playback {
	let fixes: PlaybackFix[] = [];
	let obs: { u: number; w: number }[] = [];
	let t0: number | null = null;
	let a0 = 0;
	let a = 0;
	let b = 1;
	let desiredLag = LAG_MIN_MS;
	let lag = LAG_MIN_MS;
	let ph: number | null = null;
	let lastNow: number | null = null;
	let gap = 0; // usual spacing, device ms
	let until = -Infinity; // runOn
	let catching = 0; // the rate of a catch-up under way; 0 without one

	function insert(f: PlaybackFix): boolean {
		let i = fixes.length;
		while (i > 0 && fixes[i - 1].t > f.t) i--;
		if (i > 0 && fixes[i - 1].t === f.t) return false;
		fixes.splice(i, 0, f);
		if (fixes.length > MAX_FIXES) fixes = fixes.slice(-MAX_FIXES);
		return true;
	}

	function refit(): void {
		if (obs.length === 0) return;
		const span = Math.max(...obs.map((o) => o.u)) - Math.min(...obs.map((o) => o.u));
		if (obs.length >= 3 && span >= FIT_MIN_SPAN_MS) {
			const k = hullSlope(obs);
			if (k !== null) b = Math.min(B_MAX, Math.max(B_MIN, k));
		}
		a = Math.min(...obs.map((o) => o.w - b * o.u));
		const wNew = Math.max(...obs.map((o) => o.w));
		let d = 0;
		for (const o of obs) if (o.w >= wNew - delayWindowMs) d = Math.max(d, o.w - (a + b * o.u));
		const gaps: number[] = [];
		for (let i = Math.max(1, fixes.length - SPACING_N); i < fixes.length; i++) {
			const g = fixes[i].t - fixes[i - 1].t;
			if (g > 0) gaps.push(g);
		}
		gap = usualSpacing(gaps);
		const spacing = gap * b;
		const margin = Math.max(60, 0.1 * spacing);
		desiredLag = Math.min(lagMaxMs, Math.max(LAG_MIN_MS, d + spacing + margin));
	}

	return {
		push(fix, arrivalMs) {
			if (!insert(fix)) return;
			if (t0 === null) {
				t0 = fix.t;
				a0 = arrivalMs;
				lag = LAG_MIN_MS;
			}
			obs.push({ u: fix.t - t0, w: arrivalMs - a0 });
			const wNew = arrivalMs - a0;
			obs = obs.filter((o) => o.w >= wNew - FIT_WINDOW_MS).slice(-MAX_OBS);
			refit();
			if (desiredLag > lag) lag = desiredLag;
		},
		runOn(t) {
			until = t;
		},
		seed(history) {
			for (const f of history) insert(f);
		},
		sample(nowMs) {
			if (!fixes.length) return null;
			const newest = fixes[fixes.length - 1];
			if (t0 === null)
				return { t: newest.t, x: newest.x, kmh: newest.kmh, settled: true, lagMs: lag };
			const dt = lastNow === null ? 0 : Math.max(0, nowMs - lastNow);
			lastNow = nowMs;
			if (lag > desiredLag) lag = Math.max(desiredLag, lag - LAG_DOWN_RATE * dt);
			const end = Math.max(newest.t, until);
			const newestU = end - t0;
			const firstU = fixes[0].t - t0;
			const target = (nowMs - a0 - lag - a) / b;
			if (ph === null) ph = Math.min(newestU, Math.max(firstU, target));
			else {
				const deficit = target - ph;
				const onWay = Number.isFinite(catchUpMs);
				if (!onWay && deficit > MAX_DEFICIT_MS) ph = target - MAX_DEFICIT_MS;
				if (deficit <= 100) catching = 0;
				else if (!catching && deficit * b > catchUpMs) catching = 1 + (deficit * b) / CATCH_MS;
				const due = waitAtStart && ph === firstU && deficit < 0;
				const rate = due
					? 0
					: Math.max(
							catching,
							Math.min(maxRate, Math.max(minRate, 1 + (target - ph) / SERVO_TAU_MS))
						);
				const step = !onWay ? dt : dt > PAUSE_MS ? 0 : Math.min(dt, CATCH_STEP_MS);
				ph = Math.min(newestU, ph + (rate * step) / b);
				if (ph === newestU) catching = 0;
			}
			const t = t0 + ph;
			let hi = fixes.length - 1;
			if (t >= newest.t)
				return {
					t: Math.min(t, end),
					x: newest.x,
					kmh: newest.kmh,
					settled: t >= end,
					lagMs: lag
				};
			let lo = 0;
			while (hi - lo > 1) {
				const mid = (lo + hi) >> 1;
				if (fixes[mid].t <= t) lo = mid;
				else hi = mid;
			}
			const p = fixes[lo];
			const q = fixes[hi];
			if (t <= p.t) return { t: p.t, x: p.x, kmh: p.kmh, settled: false, lagMs: lag };
			const f = (t - p.t) / (q.t - p.t);
			return {
				t,
				x: p.x + f * (q.x - p.x),
				kmh: p.kmh + f * (q.kmh - p.kmh),
				settled: false,
				lagMs: lag
			};
		},
		reset() {
			fixes = [];
			obs = [];
			t0 = null;
			a0 = 0;
			a = 0;
			b = 1;
			desiredLag = LAG_MIN_MS;
			lag = LAG_MIN_MS;
			ph = null;
			lastNow = null;
			gap = 0;
			until = -Infinity;
			catching = 0;
		},
		get lagMs() {
			return lag;
		},
		get spacingMs() {
			return gap;
		},
		get model() {
			return { a, b };
		}
	};
}
