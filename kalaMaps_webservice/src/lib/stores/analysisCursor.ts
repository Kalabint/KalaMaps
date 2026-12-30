import { writable } from 'svelte/store';

/**
 * A cursor on a corridor chart, driven from somewhere else.
 *
 * The chart already moves itself two ways: a pointer over it (hover) and a live
 * device on it (the fly-by). This is the third, for a page that owns a clock and
 * wants the chart to follow it. Trip-replay is the case it was written for: it
 * plays a recorded trip back, and the same trip's corridor should show where the
 * playback has got to.
 *
 * It carries a TIME, not a distance. The driver knows what moment it is showing;
 * only the page holding the corridor knows how that moment maps onto a distance
 * along it, and that mapping is different for every source. The device travels
 * with it so a chart showing one device ignores a cursor about another.
 */
export type AnalysisCursor = { deviceId: number; ts: number };

export const analysisCursor = writable<AnalysisCursor | null>(null);

/** Put the cursor at `ts` (epoch ms) on `deviceId`'s trip. */
export function driveCursor(deviceId: number, ts: number): void {
	analysisCursor.set({ deviceId, ts });
}

/** Hand the cursor back: the chart falls back to hover. */
export function releaseCursor(): void {
	analysisCursor.set(null);
}

type Timeline = { ts: number; km: number }[];

/** `y` at `at` on rows ascending in `x`, linear between rows; clamped to the ends, null if empty. */
function interpOn(rows: Timeline, x: 'ts' | 'km', y: 'ts' | 'km', at: number): number | null {
	if (!rows.length) return null;
	if (at <= rows[0][x]) return rows[0][y];
	const last = rows[rows.length - 1];
	if (at >= last[x]) return last[y];
	let lo = 0;
	let hi = rows.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (rows[mid][x] <= at) lo = mid;
		else hi = mid;
	}
	const a = rows[lo];
	const b = rows[hi];
	const span = b[x] - a[x];
	return span > 0 ? a[y] + ((at - a[x]) / span) * (b[y] - a[y]) : a[y];
}

/**
 * Distance along the corridor at `ts`, interpolated between the two fixes it
 * falls between; clamped to the ends, null if the timeline is empty.
 *
 * The timeline must be sorted by ts, which a trip's fixes are.
 */
export function kmAtTs(timeline: Timeline, ts: number): number | null {
	return interpOn(timeline, 'ts', 'km', ts);
}

/** The inverse: time at distance `km`. The timeline must ascend in km too. */
export function tsAtKm(timeline: Timeline, km: number): number | null {
	return interpOn(timeline, 'km', 'ts', km);
}

/**
 * The time the drive first reached `km`, clamped as tsAtKm: a stop holds one
 * distance over many fixes, and tsAtKm answers the last of them.
 */
export function firstTsAtKm(timeline: Timeline, km: number): number | null {
	if (!timeline.length) return null;
	const at = Math.min(km, timeline[timeline.length - 1].km);
	let lo = 0;
	let hi = timeline.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (timeline[mid].km < at) lo = mid + 1;
		else hi = mid;
	}
	if (lo === 0) return timeline[0].ts;
	const a = timeline[lo - 1];
	const b = timeline[lo];
	return a.ts + ((at - a.km) / (b.km - a.km)) * (b.ts - a.ts);
}
