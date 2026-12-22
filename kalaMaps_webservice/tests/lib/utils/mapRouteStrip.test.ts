import { describe, it, expect } from 'vitest';
import {
	AHEAD_KM,
	BACK_KM,
	bandPoints,
	deltaBehind,
	deltaLabel,
	ownPoints,
	predictedPoints,
	qualityAt,
	qualityIsFallback,
	qualityLabel,
	routeStrip,
	speedAxis,
	windowKm
} from '$lib/utils/mapRouteStrip';
import { cellsFrom, type TrailFix } from '$lib/utils/liveDelta';
import { SPEED_EDGES } from '$lib/components/stats/flyby';
import type { SpeedPositionRow } from '$lib/components/stats/routeChart';

/** A speed CDF at SPEED_EDGES from point masses { kmh: share }. */
function speedCdf(masses: Record<number, number>): number[] {
	return SPEED_EDGES.map((e) =>
		Object.entries(masses).reduce((s, [v, w]) => s + (Number(v) < e ? w : 0), 0)
	);
}

/** Cells of 20 m from `fromKm` to `toKm`, all with the same distribution. */
function history(
	fromKm: number,
	toKm: number,
	cdf: number[],
	extra: Partial<SpeedPositionRow> = {}
): SpeedPositionRow[] {
	const n = Math.round((toKm - fromKm) / 0.02);
	return Array.from({ length: n }, (_, i) => ({
		pos: Math.round(fromKm / 0.02) + i,
		cum_km: fromKm + i * 0.02,
		n: 50,
		t: 10,
		cdf,
		...extra
	}));
}

const fix = (km: number, kmh: number, t: number): TrailFix => ({ km, kmh, t, lon: 7.4, lat: 47.19 });
/** One fix per second at a constant speed from fromKm to endKm. */
function drive(kmh: number, fromKm: number, endKm: number): TrailFix[] {
	const n = Math.round(((endKm - fromKm) / kmh) * 3600);
	return Array.from({ length: n + 1 }, (_, i) =>
		fix(fromKm + ((endKm - fromKm) * i) / n, kmh, i * 1000)
	);
}

const USUAL_60 = speedCdf({ 60: 1 });
/** Half the time at 40, half at 80: a spread. */
const SPREAD = speedCdf({ 20: 0.1, 40: 0.4, 80: 0.4, 100: 0.1 });

describe('windowKm', () => {
	it('runs 500 m behind to 1 km ahead of the device', () => {
		const w = windowKm(12);
		expect(w.fromKm).toBeCloseTo(12 - BACK_KM);
		expect(w.toKm).toBeCloseTo(12 + AHEAD_KM);
		expect(w.nowKm).toBe(12);
	});
});

describe('bandPoints', () => {
	it('gives ordered percentiles inside the window, and nothing outside it', () => {
		const cells = cellsFrom(history(0, 3, USUAL_60), SPEED_EDGES);
		const runs = bandPoints(cells, SPEED_EDGES, 1, 2.5);
		expect(runs).toHaveLength(1);
		for (const p of runs[0]) {
			expect(p.km).toBeGreaterThan(1);
			expect(p.km).toBeLessThan(2.5);
			expect(p.p05).toBeLessThanOrEqual(p.p25);
			expect(p.p25).toBeLessThanOrEqual(p.p50);
			expect(p.p50).toBeLessThanOrEqual(p.p75);
			expect(p.p75).toBeLessThanOrEqual(p.p95);
			expect(Math.abs(p.p50 - 60)).toBeLessThan(5);
		}
	});

	it('draws the wide band wider than the inner one where the history spreads', () => {
		const [run] = bandPoints(cellsFrom(history(0, 1, SPREAD), SPEED_EDGES), SPEED_EDGES, 0, 1);
		expect(run[0].p95 - run[0].p05).toBeGreaterThan(run[0].p75 - run[0].p25);
	});

	it('splits at a hole in the history and leaves the hole empty', () => {
		const rows = [...history(0, 1, USUAL_60), ...history(1.5, 3, USUAL_60)];
		const runs = bandPoints(cellsFrom(rows, SPEED_EDGES), SPEED_EDGES, 0, 3);
		expect(runs).toHaveLength(2);
		expect(runs[0].every((p) => p.km < 1.1)).toBe(true);
		expect(runs[1].every((p) => p.km > 1.4)).toBe(true);
	});

	it('is empty without history', () => {
		expect(bandPoints([], SPEED_EDGES, 0, 3)).toEqual([]);
	});
});

describe('ownPoints', () => {
	it('keeps the fixes of the 500 m behind, as driven', () => {
		const pts = ownPoints(drive(60, 0, 2), 1.5, 2);
		expect(pts.length).toBeGreaterThan(10);
		expect(pts[0].km).toBeGreaterThanOrEqual(1.5);
		expect(pts[pts.length - 1].km).toBeCloseTo(2);
		expect(pts.every((p) => p.kmh === 60)).toBe(true);
	});
});

describe('predictedPoints', () => {
	const state = {
		cumM: [0, 1000, 1500, 2000, 4000],
		predictedKmh: [null, null, 70, 80, null] as (number | null)[],
		predictionFromKm: 1.5
	};
	it('reads the predicted speed from the prediction start up to the window end', () => {
		expect(predictedPoints(state, 1.2, 2.2)).toEqual([
			{ km: 1.5, kmh: 70 },
			{ km: 2, kmh: 80 }
		]);
	});
	it('is empty without a prediction', () => {
		expect(predictedPoints({ ...state, predictionFromKm: null }, 1.2, 2.2)).toEqual([]);
	});
});

describe('deltaBehind', () => {
	const cells = cellsFrom(history(0, 3, USUAL_60), SPEED_EDGES);

	it('is positive when the drive was slower than usual', () => {
		expect(deltaBehind(drive(40, 0, 2), cells, 2)!).toBeGreaterThan(3);
	});

	it('is negative when the drive was faster than usual', () => {
		expect(deltaBehind(drive(90, 0, 2), cells, 2)!).toBeLessThan(-3);
	});

	it('is null, not zero, where there is no history', () => {
		expect(deltaBehind(drive(60, 0, 2), [], 2)).toBeNull();
		const far = cellsFrom(history(10, 12, USUAL_60), SPEED_EDGES);
		expect(deltaBehind(drive(60, 0, 2), far, 2)).toBeNull();
	});

	it('is null with too little trail to judge', () => {
		expect(deltaBehind(drive(60, 0, 0.05), cells, 0.05)).toBeNull();
		expect(deltaBehind([], cells, 2)).toBeNull();
	});
});

describe('deltaLabel', () => {
	it('names the sign, rounds to seconds and calls under 1 s as usual', () => {
		expect(deltaLabel(4.2)).toBe('+4 s vs usual');
		expect(deltaLabel(-2.4)).toBe('-2 s vs usual');
		expect(deltaLabel(0.6)).toBe('as usual');
		expect(deltaLabel(-0.9)).toBe('as usual');
		expect(deltaLabel(null)).toBeNull();
	});
});

describe('speedAxis', () => {
	it('zooms to the values shown with padding and tidy ticks, not to zero', () => {
		const a = speedAxis([100, 108, 115]);
		expect(a.lo).toBeGreaterThan(80);
		expect(a.lo).toBeLessThanOrEqual(97);
		expect(a.hi).toBeGreaterThanOrEqual(118);
		expect(a.hi).toBeLessThan(140);
		expect(a.ticks[0]).toBe(a.lo);
		expect(a.ticks[a.ticks.length - 1]).toBe(a.hi);
		expect(a.ticks.every((t) => t % 5 === 0)).toBe(true);
	});

	it('widens a degenerate span around the value', () => {
		const a = speedAxis([60, 60]);
		expect(a.lo).toBeLessThan(60);
		expect(a.hi).toBeGreaterThan(60);
	});

	it('never goes below zero', () => {
		expect(speedAxis([0, 2]).lo).toBe(0);
	});
});

describe('qualityAt', () => {
	const sample = (rows: SpeedPositionRow[], km: number) =>
		qualityAt(rows, cellsFrom(rows, SPEED_EDGES), km, 14);

	it('reports the sample count and the own-hour tier at the device', () => {
		expect(sample(history(0, 2, USUAL_60, { n: 2400, hour: true }), 1)).toEqual({
			n: 2400,
			tier: 'hour',
			hourUtc: 14
		});
	});

	it('reports all hours where the hour was too thin', () => {
		expect(sample(history(0, 2, USUAL_60), 1)?.tier).toBe('all-hours');
	});

	it('reports the neighbour tier, as a fallback, where the cell was pooled', () => {
		const q = sample(history(0, 2, USUAL_60, { pooled: true }), 1);
		expect(q?.tier).toBe('neighbours');
		expect(qualityIsFallback(q)).toBe(true);
		expect(qualityIsFallback(sample(history(0, 2, USUAL_60), 1))).toBe(false);
	});

	it('reads the cell under the device, not its neighbours', () => {
		const rows = [...history(0, 1, USUAL_60, { n: 10 }), ...history(1, 2, USUAL_60, { n: 900 })];
		expect(sample(rows, 0.5)?.n).toBe(10);
		expect(sample(rows, 1.5)?.n).toBe(900);
	});

	it('is null where nothing has history under the device', () => {
		expect(sample(history(0, 1, USUAL_60), 5)).toBeNull();
	});
});

describe('qualityLabel', () => {
	it('words the count and the tier compactly', () => {
		expect(qualityLabel({ n: 2400, tier: 'hour', hourUtc: 7 })).toBe('2.4k pts · 07h UTC');
		expect(qualityLabel({ n: 310, tier: 'all-hours', hourUtc: 7 })).toBe('310 pts · all hours');
		expect(qualityLabel({ n: 310, tier: 'neighbours', hourUtc: 7 })).toBe('310 pts · nearby cells');
		expect(qualityLabel(null)).toBeNull();
	});
});

describe('routeStrip', () => {
	const base = { edges: SPEED_EDGES, cumM: [], predictedKmh: [], predictionFromKm: null };

	it('draws the own line with no history and leaves delta and quality out', () => {
		const s = routeStrip({ ...base, trail: drive(60, 0, 2), positions: [], positionKm: 2 }, []);
		expect(s.band).toEqual([]);
		expect(s.own.length).toBeGreaterThan(10);
		expect(s.deltaS).toBeNull();
		expect(s.quality).toBeNull();
		expect(s.lo).toBeLessThan(60);
		expect(s.hi).toBeGreaterThan(60);
	});

	it('adds bands, delta, quality and an axis that spans everything shown', () => {
		const positions = history(0, 4, SPREAD);
		const cells = cellsFrom(positions, SPEED_EDGES);
		const s = routeStrip({ ...base, trail: drive(40, 0, 2), positions, positionKm: 2 }, cells);
		expect(s.band.length).toBe(1);
		expect(s.deltaS!).toBeGreaterThan(0);
		expect(s.quality?.n).toBe(50);
		expect(s.lo).toBeLessThanOrEqual(Math.min(...s.band[0].map((p) => p.p05)));
		expect(s.hi).toBeGreaterThanOrEqual(Math.max(...s.band[0].map((p) => p.p95)));
	});
});
