import { describe, it, expect } from 'vitest';
import {
	columnCount,
	speedBucketMasses,
	foldBinWeights,
	normalizeToUnitMax,
	mapColumnsToPositions,
	buildSpeedGrid,
	buildFoldGrid,
	MAX_COLUMNS,
	gaussianSmoothMasked,
	tipLeft,
	foldAt,
	type Grid
} from '$lib/components/insights/routeChart';

// The chart is only as honest as these transforms: bucket masses from the CDF,
// the Jensen occupancy→flow correction, unit-max column normalization and the
// nearest-position column mapping (with −1 = background for data gaps).

describe('columnCount', () => {
	it('caps at MAX_COLUMNS and never returns less than 1', () => {
		expect(columnCount(5000)).toBe(MAX_COLUMNS);
		expect(columnCount(12)).toBe(12);
		expect(columnCount(0)).toBe(1);
	});
});

describe('speedBucketMasses', () => {
	it('differences the CDF and weights each bucket by its mid speed (Jensen)', () => {
		// mids: 1, 3, 5 → masses: 0.25·1, 0.5·3, 0.25·5
		const out = speedBucketMasses([0, 0.25, 0.75, 1], [0, 2, 4, 6]);
		expect(Array.from(out)).toEqual([0.25, 1.5, 1.25]);
	});

	it('floors the speed weight at 1 so the standing bucket keeps its mass', () => {
		// mids: 0.5 (→ clamped to 1), 2
		const out = speedBucketMasses([0, 0.5, 1], [0, 1, 3]);
		expect(Array.from(out)).toEqual([0.5, 1]);
	});

	it('returns edges.length − 1 buckets', () => {
		const edges = Array.from({ length: 96 }, (_, i) => i * 2);
		const cdf = Array.from({ length: 96 }, (_, i) => i / 95);
		expect(speedBucketMasses(cdf, edges).length).toBe(95);
	});
});

describe('foldBinWeights', () => {
	it('densifies the sparse bins and drops out-of-range keys', () => {
		const out = foldBinWeights({ '0': 2, '5': 1, '239': 0.5, '240': 7, '-1': 3 }, 240);
		expect(out.length).toBe(240);
		expect(out[0]).toBe(2);
		expect(out[5]).toBe(1);
		expect(out[239]).toBe(0.5);
		expect(Array.from(out).reduce((s, v) => s + v, 0)).toBe(3.5);
	});
});

describe('normalizeToUnitMax', () => {
	it('scales the column so its max is 1', () => {
		const out = normalizeToUnitMax(new Float64Array([2, 4, 1]));
		expect(Array.from(out)).toEqual([0.5, 1, 0.25]);
	});

	it('leaves an all-zero column untouched (background, not NaN)', () => {
		const out = normalizeToUnitMax(new Float64Array([0, 0, 0]));
		expect(Array.from(out)).toEqual([0, 0, 0]);
	});
});

describe('mapColumnsToPositions', () => {
	it('maps each column center to the nearest position, −1 beyond the gap limit', () => {
		// Centers for 5 columns over 10 km: 1, 3, 5, 7, 9.
		const out = mapColumnsToPositions([1, 3, 9], 10, 5, 1.5);
		expect(Array.from(out)).toEqual([0, 1, -1, -1, 2]);
	});

	it('returns all −1 for an empty position list', () => {
		expect(Array.from(mapColumnsToPositions([], 10, 3, 100))).toEqual([-1, -1, -1]);
	});
});

describe('buildSpeedGrid', () => {
	// Two positions on a 2 km route → 2 columns (centers 0.5 and 1.5 km).
	const positions = [
		{ pos: 0, cum_km: 0.5, n: 20, t: 1, cdf: [0, 1, 1, 1] }, // all mass in bucket 0
		{ pos: 1, cum_km: 1.5, n: 20, t: 1, cdf: [0, 0, 0, 1] } // all mass in bucket 2
	];
	const edges = [0, 2, 4, 6];

	it('places each normalized column at its mapped position (row 0 = 0 km/h)', () => {
		const grid = buildSpeedGrid(positions, edges, 2);
		expect(grid.nCols).toBe(2);
		expect(grid.nRows).toBe(3);
		// values[row * nCols + col]
		expect(grid.values[0 * 2 + 0]).toBe(1); // pos 0: bucket 0
		expect(grid.values[2 * 2 + 0]).toBe(0);
		expect(grid.values[2 * 2 + 1]).toBe(1); // pos 1: bucket 2
		expect(grid.values[0 * 2 + 1]).toBe(0);
	});

	it('normalizes every non-gap column to unit max despite the Jensen weights', () => {
		const spread = [{ pos: 0, cum_km: 0.5, n: 20, t: 1, cdf: [0, 0.5, 0.75, 1] }];
		const grid = buildSpeedGrid(spread, edges, 1);
		const col = [grid.values[0], grid.values[1], grid.values[2]];
		// masses: 0.5·1, 0.25·3, 0.25·5 → max is bucket 2
		expect(Math.max(...col)).toBe(1);
		expect(col[2]).toBe(1);
		expect(col[0]).toBeCloseTo(0.5 / 1.25);
		expect(col[1]).toBeCloseTo(0.75 / 1.25);
	});

	it('leaves unmatched columns all-zero (honest gaps)', () => {
		// 4 positions clustered at the start of a 40 km route → 4 columns with
		// centers 5, 15, 25, 35 km and gap limit (40/4)·1.5 = 15 km.
		const clustered = [0.1, 0.2, 0.3, 0.4].map((km, i) => ({
			pos: i,
			cum_km: km,
			n: 10,
			t: 1,
			cdf: [0, 1, 1, 1]
		}));
		const grid = buildSpeedGrid(clustered, edges, 40);
		const colSum = (c: number) =>
			grid.values[0 * 4 + c] + grid.values[1 * 4 + c] + grid.values[2 * 4 + c];
		expect(colSum(0)).toBeGreaterThan(0);
		expect(colSum(1)).toBeGreaterThan(0);
		expect(colSum(2)).toBe(0);
		expect(colSum(3)).toBe(0);
	});

	it('handles an empty response without dividing by zero', () => {
		const grid = buildSpeedGrid([], edges, 10);
		expect(grid.nCols).toBe(1);
		expect(Array.from(grid.values)).toEqual([0, 0, 0]);
	});
});

describe('buildFoldGrid', () => {
	it('densifies sparse bins per column and normalizes to unit max', () => {
		const positions = [{ pos: 0, cum_km: 0.5, w: 6, bins: { '1': 4, '2': 2 } }];
		const grid = buildFoldGrid(positions, 240, 1);
		expect(grid.nCols).toBe(1);
		expect(grid.nRows).toBe(240);
		expect(grid.values[1]).toBe(1);
		expect(grid.values[2]).toBe(0.5);
		expect(grid.values[0]).toBe(0);
	});
});

describe('gaussianSmoothMasked', () => {
	// 5 cols × 3 rows; col 2 is a gap (all-zero), cols 0,1,3,4 carry data.
	const mk = (): Grid => {
		const values = new Float32Array(5 * 3);
		for (const c of [0, 1, 3, 4]) values[1 * 5 + c] = 1; // mass in row 1 only
		return { values, nCols: 5, nRows: 3 };
	};

	it('gap columns neither receive nor donate mass', () => {
		const out = gaussianSmoothMasked(mk(), 0.5, 1.0);
		for (let r = 0; r < 3; r++) expect(out.values[r * 5 + 2]).toBe(0);
	});

	it('columns beside a gap keep unit max (kernel renormalized, no fade)', () => {
		const out = gaussianSmoothMasked(mk(), 0.5, 1.0);
		expect(out.values[1 * 5 + 1]).toBeCloseTo(1, 6);
		expect(out.values[1 * 5 + 3]).toBeCloseTo(1, 6);
	});

	it('spreads mass symmetrically along the value axis', () => {
		const out = gaussianSmoothMasked(mk(), 0.5, 1.0);
		expect(out.values[0 * 5 + 0]).toBeGreaterThan(0);
		expect(out.values[0 * 5 + 0]).toBeCloseTo(out.values[2 * 5 + 0], 6);
		expect(out.values[0 * 5 + 0]).toBeLessThan(out.values[1 * 5 + 0]);
	});

	it('wrapRows carries mass across the top/bottom edge, as on a clock face', () => {
		// 1 col × 6 rows, mass in the last row only.
		const g: Grid = { values: new Float32Array([0, 0, 0, 0, 0, 1]), nCols: 1, nRows: 6 };
		const open = gaussianSmoothMasked(g, 1, 1);
		const wrapped = gaussianSmoothMasked(g, 1, 1, true);
		expect(open.values[0]).toBe(0);
		expect(wrapped.values[0]).toBeGreaterThan(0);
		expect(wrapped.values[0]).toBeCloseTo(wrapped.values[4], 6);
	});
});

describe('tipLeft', () => {
	it('centres the tip on the pointer', () => {
		expect(tipLeft(400, 200, 900)).toBe(300);
	});
	it('stops at both edges', () => {
		expect(tipLeft(50, 200, 900)).toBe(0);
		expect(tipLeft(880, 200, 900)).toBe(700);
	});
	it('starts at 0 in a box narrower than the tip', () => {
		expect(tipLeft(150, 480, 360)).toBe(0);
	});
});

describe('foldAt', () => {
	it('puts an instant where the server bins it', () => {
		// hour: minutes of the UTC-epoch hour, the server's epoch % 3600.
		expect(foldAt((5 * 3600 + 90) * 1000, 'hour')).toBeCloseTo(1.5);
		// day and week: local clock; 2026-09-30 is a Wednesday (ISO day 3).
		const wed = new Date(2026, 8, 30, 14, 30).getTime();
		expect(foldAt(wed, 'day')).toBeCloseTo(14.5);
		expect(foldAt(wed, 'week')).toBeCloseTo(2 + 14.5 / 24);
		expect(foldAt(new Date(2026, 9, 4, 23, 0).getTime(), 'week')).toBeCloseTo(6 + 23 / 24);
	});
});
