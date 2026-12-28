/**
 * Pulse live: /api/pulse sums km_pruned, which fills as the pruner runs (5 to
 * 25 min behind). Its `tail` (raw fixes from the last pruned row
 * on) and the relay's fixes after that fold into the same [bucket start ms,
 * metres] series.
 */
import { BUCKET_H } from '$lib/utils/pulseCurves';
import { TRIP_GAP_S } from '$lib/shared/trips';

export interface LiveFix {
	t: number;
	lon: number;
	lat: number;
	kmh: number;
}

/** A segment counts when either end moves at least this fast (pulse.ts MOVING_KMH). */
export const LIVE_MOVING_KMH = 3;
const BUCKET_MS = BUCKET_H * 3_600_000;

function chordM(a: LiveFix, b: LiveFix): number {
	const p = Math.PI / 180;
	const s =
		Math.sin(((b.lat - a.lat) * p) / 2) ** 2 +
		Math.cos(a.lat * p) * Math.cos(b.lat * p) * Math.sin(((b.lon - a.lon) * p) / 2) ** 2;
	return 2 * 6_371_000 * Math.asin(Math.sqrt(s));
}

/**
 * Metres between consecutive fixes, in the epoch-aligned 5-minute bucket of
 * each segment's earlier fix, as PULSE_SERIES_SQL keys them. The first fix is
 * the last pruned row (the API's tail), so the series starts where the
 * server's ends. Segments where neither end reaches LIVE_MOVING_KMH are left
 * out: a parked device's jitter is not distance. Nor is the chord across a
 * silence, which no drive holds.
 */
export function liveSeries(fixes: LiveFix[]): [number, number][] {
	const out = new Map<number, number>();
	for (let i = 1; i < fixes.length; i++) {
		const a = fixes[i - 1];
		const b = fixes[i];
		if (Math.max(a.kmh, b.kmh) < LIVE_MOVING_KMH || b.t - a.t > TRIP_GAP_S * 1000) continue;
		const bucket = Math.floor(a.t / BUCKET_MS) * BUCKET_MS;
		out.set(bucket, (out.get(bucket) ?? 0) + chordM(a, b));
	}
	return [...out.entries()].sort((x, y) => x[0] - y[0]);
}

/** Two series as one, sorted by bucket, metres summed where both have it. */
export function mergeSeries(a: [number, number][], b: [number, number][]): [number, number][] {
	if (!b.length) return a;
	const out = new Map<number, number>(a);
	for (const [t, m] of b) out.set(t, (out.get(t) ?? 0) + m);
	return [...out.entries()].sort((x, y) => x[0] - y[0]);
}
