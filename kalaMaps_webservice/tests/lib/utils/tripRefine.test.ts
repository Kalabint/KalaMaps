import { describe, it, expect } from 'vitest';
import { markerAt, positionsOnAxis, spliceRange, tripViews } from '$lib/utils/tripRefine';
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
			[
				{ ts: 100_000, km: 0 },
				{ ts: 200_000, km: 4 }
			],
			timeline
		);
		expect(out.map((p) => p.cum_km)).toEqual([1, 2, 3]);
		expect(out.map((p) => p.n)).toEqual([1, 2, 3]);
	});
});

describe('tripViews', () => {
	it('thins once: geometry, timeline and trace share the kept fixes', () => {
		// 0.0001 deg lng ~ 7.6 m at 47 N: every other fix is under COORD_STEP_M (15 m).
		const pts = Array.from({ length: 11 }, (_, i) => T(i * 1000, 7 + i * 0.0001));
		const v = tripViews(pts);
		expect(v.coords.length).toBe(v.timeline.length);
		expect(v.trail.map((p) => p.ts)).toEqual(v.timeline.map((p) => p.ts));
		expect(v.timeline[0]).toEqual({ ts: 0, km: 0 });
		expect(v.timeline[v.timeline.length - 1].ts).toBe(10_000);
		expect(v.coords.length).toBeLessThan(pts.length);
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
