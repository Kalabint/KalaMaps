import { describe, it, expect } from 'vitest';
import {
	markerAt,
	pointAtTs,
	positionsOnAxis,
	spliceRange,
	tsAtKm
} from '$lib/utils/tripRefine';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

const T = (ts: number, lng: number, lat = 47): TrackPoint => ({
	ts,
	lng,
	lat,
	speed: 50,
	course: 0,
	alt: 0
});

// 0 km at t=0, 1 km at t=100 s, 3 km at t=200 s.
const timeline = [
	{ ts: 0, km: 0 },
	{ ts: 100_000, km: 1 },
	{ ts: 200_000, km: 3 }
];

describe('tsAtKm', () => {
	it('inverts the timeline, linear between entries, clamped', () => {
		expect(tsAtKm(timeline, 0.5)).toBe(50_000);
		expect(tsAtKm(timeline, 2)).toBe(150_000);
		expect(tsAtKm(timeline, -1)).toBe(0);
		expect(tsAtKm(timeline, 9)).toBe(200_000);
		expect(tsAtKm([], 1)).toBeNull();
	});
});

describe('pointAtTs', () => {
	it('interpolates by time and clamps to the ends', () => {
		const track = [T(0, 7), T(10_000, 8), T(20_000, 8, 48)];
		expect(pointAtTs(track, 5_000)).toEqual([7.5, 47]);
		expect(pointAtTs(track, 15_000)).toEqual([8, 47.5]);
		expect(pointAtTs(track, -5)).toEqual([7, 47]);
		expect(pointAtTs(track, 99_999)).toEqual([8, 48]);
		expect(pointAtTs([], 1)).toBeNull();
	});
});

describe('spliceRange', () => {
	it('replaces the base items inside the fine range', () => {
		const base = [0, 1, 2, 3, 4, 5].map((km) => ({ km, src: 'base' }));
		const fine = [1.5, 2, 2.5, 3.2].map((km) => ({ km, src: 'fine' }));
		expect(spliceRange(base, fine, (p) => p.km).map((p) => `${p.src}:${p.km}`)).toEqual([
			'base:0',
			'base:1',
			'fine:1.5',
			'fine:2',
			'fine:2.5',
			'fine:3.2',
			'base:4',
			'base:5'
		]);
		expect(spliceRange(base, fine.slice(0, 1), (p) => p.km)).toBe(base);
	});
});

describe('positionsOnAxis', () => {
	it('maps stretch km to axis km through time', () => {
		// A 4 km stretch covering t=100..200 s, i.e. axis km 1..3.
		const out = positionsOnAxis(
			[
				{ cum_km: 0, n: 1 },
				{ cum_km: 2, n: 2 },
				{ cum_km: 4, n: 3 }
			],
			[0, 4],
			[100_000, 200_000],
			timeline
		);
		expect(out.map((p) => p.cum_km)).toEqual([1, 2, 3]);
		expect(out.map((p) => p.n)).toEqual([1, 2, 3]);
	});
});

describe('markerAt', () => {
	it('puts a trip marker on the drawn line at the time of that km', () => {
		const drawn = [T(0, 7), T(100_000, 8), T(200_000, 9)];
		expect(markerAt(2, { timeline }, drawn, null, null)).toEqual([8.5, 47]);
	});

	it('falls back to the chart geometry without a trip', () => {
		const coords: [number, number][] = [
			[7, 47],
			[8, 47]
		];
		const at = markerAt(0, null, [], coords, new Float64Array([0, 76]));
		expect(at).toEqual([7, 47]);
		expect(markerAt(0, null, [], null, null)).toBeNull();
	});
});
