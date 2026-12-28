import { describe, it, expect } from 'vitest';
import {
	BUCKET_H,
	cumAt,
	dayCurves,
	fmtKm,
	localMidnight,
	medianCurve,
	movingStreak,
	niceStep,
	plotWidth,
	scaleKm
} from '$lib/utils/pulseCurves';

const H = 3_600_000;

describe('dayCurves', () => {
	const days = ['2026-09-27', '2026-09-28'];
	const d0 = localMidnight(days[0]);
	const d1 = localMidnight(days[1]);

	it('puts each bucket on its own day and accumulates km', () => {
		const c = dayCurves(
			days,
			[
				[d0 + 8 * H, 2000],
				[d0 + 17 * H, 3000],
				[d1 + 9 * H, 1500]
			],
			null
		);
		const a = c.get(days[0])!;
		expect(cumAt(a, 7.9)).toBe(0);
		expect(cumAt(a, 8 + BUCKET_H)).toBeCloseTo(2);
		expect(cumAt(a, 12)).toBeCloseTo(2);
		expect(cumAt(a, 24)).toBeCloseTo(5);
		expect(cumAt(c.get(days[1])!, 24)).toBeCloseTo(1.5);
	});

	it('rises linearly across a bucket', () => {
		const a = dayCurves(days, [[d0 + 10 * H, 1000]], null).get(days[0])!;
		expect(cumAt(a, 10 + BUCKET_H / 2)).toBeCloseTo(0.5);
	});

	it('ends the day that holds endMs at that instant', () => {
		const b = dayCurves(days, [[d1 + 9 * H, 1500]], d1 + 14 * H).get(days[1])!;
		expect(b[b.length - 1][0]).toBeCloseTo(14);
		const a = dayCurves(days, [], d1 + 14 * H).get(days[0])!;
		expect(a[a.length - 1][0]).toBeCloseTo(24);
	});

	it('drops buckets before the first day', () => {
		const a = dayCurves(days, [[d0 - 2 * H, 9000]], null).get(days[0])!;
		expect(cumAt(a, 24)).toBe(0);
	});
});

describe('medianCurve', () => {
	it('is the pointwise median', () => {
		const flat = (km: number): [number, number][] => [
			[0, km],
			[24, km]
		];
		const m = medianCurve([flat(1), flat(5), flat(3)], 6);
		expect(m.map(([, y]) => y)).toEqual([3, 3, 3, 3, 3]);
		expect(medianCurve([flat(2), flat(4)], 12).map(([, y]) => y)).toEqual([3, 3, 3]);
		expect(medianCurve([])).toEqual([]);
	});
});

describe('movingStreak', () => {
	it('counts back from the last day, skipping a still-empty last day', () => {
		expect(movingStreak([5, 0, 3, 4, 0])).toBe(2);
		expect(movingStreak([5, 0, 3, 4, 1])).toBe(3);
		expect(movingStreak([0, 0])).toBe(0);
	});
});

describe('niceStep / fmtKm', () => {
	it('picks round steps', () => {
		expect(niceStep(40)).toBe(10);
		expect(niceStep(7)).toBe(2);
		expect(niceStep(390)).toBe(100);
	});
	it('formats km', () => {
		expect(fmtKm(4.24)).toBe('4.2');
		expect(fmtKm(123.4)).toBe('123');
	});
});

describe('plotWidth', () => {
	it('is never negative: a 0 px container is a legitimate transient', () => {
		expect(plotWidth(640, 34, 52)).toBe(554);
		expect(plotWidth(0, 34, 52)).toBe(0);
		expect(plotWidth(40, 34, 52)).toBe(0);
	});
});

describe('scaleKm', () => {
	const to = (km: number): [number, number][] => [
		[0, 0],
		[24, km]
	];
	const others = [to(0), to(37), to(59), to(0), to(0), to(0)];

	it('holds the chosen day and the median where they reach farther', () => {
		expect(scaleKm(80, 0, others)).toBe(80);
		expect(scaleKm(0, 70, others)).toBe(70);
		expect(scaleKm(65, 70, others)).toBe(70);
	});

	it('holds three quarters of the days with distance, the one very long day aside', () => {
		const days = [to(0), to(0), to(0.02), to(12), to(15), to(20), to(400)];
		expect(scaleKm(0, 0, days)).toBe(20);
		expect(scaleKm(30, 0, days)).toBe(30);
	});

	it('holds all of up to three days with distance', () => {
		expect(scaleKm(0, 0, others)).toBe(59);
		expect(scaleKm(0, 0, [to(0)])).toBe(0);
		expect(scaleKm(0, 0, [])).toBe(0);
	});
});
