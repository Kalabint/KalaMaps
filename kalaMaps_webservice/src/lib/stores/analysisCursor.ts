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

/**
 * Distance along the corridor at `ts`, interpolated between the two fixes it
 * falls between; clamped to the ends, null if the timeline is empty.
 *
 * The timeline must be sorted by ts, which a trip's fixes are.
 */
export function kmAtTs(timeline: { ts: number; km: number }[], ts: number): number | null {
	if (!timeline.length) return null;
	if (ts <= timeline[0].ts) return timeline[0].km;
	const last = timeline[timeline.length - 1];
	if (ts >= last.ts) return last.km;
	let lo = 0;
	let hi = timeline.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (timeline[mid].ts <= ts) lo = mid;
		else hi = mid;
	}
	const a = timeline[lo];
	const b = timeline[hi];
	const span = b.ts - a.ts;
	return span > 0 ? a.km + ((ts - a.ts) / span) * (b.km - a.km) : a.km;
}
