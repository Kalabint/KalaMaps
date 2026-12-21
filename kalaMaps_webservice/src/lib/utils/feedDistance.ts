/**
 * Distance driven, read from the followed device's own feed.
 *
 * The live chart's x axis is this distance, not a position snapped onto map
 * geometry: a snapped position runs backwards when the car reverses or the
 * geometry doubles back, a counter does not. Per device the source is the first
 * of these the first fix carries, and it is kept for the whole follow:
 *
 *   attributes.tripOdometer, attributes.odometer, attributes.totalDistance
 *   (all metres), else the great-circle distance between consecutive fixes.
 *
 * A step is the counter's difference when both fixes carry it and it did not
 * fall. A fix without the value, or a counter that went down (reset, new trip),
 * continues by the great-circle increment instead: the axis stays continuous and
 * never decreases, and no zero distance is invented for a missing value.
 */
import { haversineM } from '$lib/utils/flybyCorridor';

export type DistanceSource = 'tripOdometer' | 'odometer' | 'totalDistance' | 'haversine';

/** Counter attributes in priority order. */
export const COUNTER_SOURCES = ['tripOdometer', 'odometer', 'totalDistance'] as const;

/** The fields of a fix the distance reads. */
export interface DistancePoint {
	lon: number;
	lat: number;
	/** The followed source's counter, metres; null when the fix lacks it. */
	v: number | null;
}

function finite(a: unknown): number | null {
	const n = typeof a === 'string' && a.trim() !== '' ? Number(a) : a;
	return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** The first counter source `attributes` carries, else the great-circle one. */
export function pickSource(attributes: Record<string, unknown> | null | undefined): DistanceSource {
	for (const k of COUNTER_SOURCES) if (finite(attributes?.[k]) !== null) return k;
	return 'haversine';
}

/** The counter of `source` in `attributes`, metres; null for none (always for 'haversine'). */
export function counterOf(
	source: DistanceSource,
	attributes: Record<string, unknown> | null | undefined
): number | null {
	return source === 'haversine' ? null : finite(attributes?.[source]);
}

/** Km from `prev` to `cur` on the axis; never negative. */
export function stepKm(prev: DistancePoint, cur: DistancePoint): number {
	if (prev.v !== null && cur.v !== null && cur.v >= prev.v) return (cur.v - prev.v) / 1000;
	return haversineM(prev.lon, prev.lat, cur.lon, cur.lat) / 1000;
}

export interface DistanceAxis {
	/** Next fix in time order; its km on the axis (0 for the first). */
	push(p: { lon: number; lat: number; attributes?: Record<string, unknown> | null }): number;
	readonly source: DistanceSource | null;
	reset(): void;
}

/** A sequential axis: for tests and for callers that see fixes once, in order. */
export function createDistanceAxis(): DistanceAxis {
	let source: DistanceSource | null = null;
	let prev: DistancePoint | null = null;
	let x = 0;
	return {
		push(p) {
			source ??= pickSource(p.attributes);
			const cur: DistancePoint = {
				lon: p.lon,
				lat: p.lat,
				v: counterOf(source, p.attributes)
			};
			if (prev) x += stepKm(prev, cur);
			prev = cur;
			return x;
		},
		get source() {
			return source;
		},
		reset() {
			source = null;
			prev = null;
			x = 0;
		}
	};
}
