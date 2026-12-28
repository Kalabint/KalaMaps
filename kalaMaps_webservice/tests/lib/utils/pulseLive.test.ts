import { describe, it, expect } from 'vitest';
import { extendSeries, liveSeries, mergeSeries, type LiveFix } from '$lib/utils/pulseLive';

/** Fixes heading east at `kmh`, one per `dtS` seconds, 10 m apart per 1 s at 36 km/h. */
function run(t0: number, n: number, kmh: number, dtS = 1): LiveFix[] {
	const mPerS = kmh / 3.6;
	const dLon = 1 / (111_320 * Math.cos((47 * Math.PI) / 180));
	return Array.from({ length: n }, (_, i) => ({
		t: t0 + i * dtS * 1000,
		lon: 8 + i * dtS * mPerS * dLon,
		lat: 47,
		kmh
	}));
}

describe('liveSeries', () => {
	const t0 = Date.UTC(2026, 9, 1, 7, 3, 0);

	it('sums the chords into the 5-minute bucket of each segment start', () => {
		// 3 min at 36 km/h from 07:03: 120 s in the 07:00 bucket, 60 s in 07:05.
		const s = liveSeries(run(t0, 181, 36));
		expect(s.map(([t]) => new Date(t).toISOString().slice(11, 16))).toEqual(['07:00', '07:05']);
		expect(s[0][1]).toBeCloseTo(1200, -1);
		expect(s[1][1]).toBeCloseTo(600, -1);
	});

	it('leaves out segments where the device is parked', () => {
		expect(liveSeries(run(t0, 60, 1))).toEqual([]);
	});

	it('leaves out the chord across a silence of a trip gap', () => {
		expect(liveSeries(run(t0, 2, 36, 16 * 60))).toEqual([]);
		expect(liveSeries(run(t0, 2, 36, 14 * 60))).toHaveLength(1);
	});
});

describe('extendSeries', () => {
	it('gives the series of the whole run, fix by fix', () => {
		const t0 = Date.UTC(2026, 9, 1, 7, 3, 0);
		// Driving across a bucket edge, a stop, a silence past a trip gap, driving again.
		const fixes = [
			...run(t0, 200, 36),
			...run(t0 + 200_000, 30, 1),
			...run(t0 + 2_000_000, 400, 50)
		];
		let series: [number, number][] = [];
		for (let i = 1; i < fixes.length; i++)
			series = extendSeries(series, fixes[i - 1], fixes[i]);
		expect(series).toEqual(liveSeries(fixes));
		expect(series.length).toBeGreaterThan(2);
	});
});

describe('mergeSeries', () => {
	it('adds metres where the buckets meet and keeps the rest in order', () => {
		expect(
			mergeSeries(
				[
					[0, 100],
					[300_000, 50]
				],
				[
					[300_000, 25],
					[600_000, 10]
				]
			)
		).toEqual([
			[0, 100],
			[300_000, 75],
			[600_000, 10]
		]);
	});
});
