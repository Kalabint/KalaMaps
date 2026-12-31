import { describe, it, expect, vi } from 'vitest';
import {
	bakeStrip,
	heatAlpha,
	foldColumns,
	bucketAt,
	buildCorridor,
	columnCountAt,
	sectionAtKm,
	sectionsFromProfile,
	shareBelow,
	speedAtQuantile,
	windowFor,
	DEFAULT_COL_M,
	MAX_STRIP_COLUMNS,
	type Section
} from '$lib/components/insights/flyby';
import type { SpeedPositionRow } from '$lib/components/insights/routeChart';

// The fly-by is only as honest as these: a corridor sampled fine enough to zoom
// into, percentiles read off the CDF, sections that do not mistake a data hole
// for a station, and a window that stays inside the section it is flying.

const EDGES = [0, 20, 40, 60, 80, 100];

/** A position whose mass sits in one bucket: CDF steps from 0 to 1 at `bucket`. */
function pos(cum_km: number, bucket: number, n = 100): SpeedPositionRow {
	const cdf = EDGES.map((_, k) => (k <= bucket ? 0 : 1));
	return { pos: 0, cum_km, n, t: n * 3, cdf };
}

describe('the heat on its ground', () => {
	it('is opaque for every value in dark mode', () => {
		for (const v of [0.001, 0.05, 0.15, 1]) expect(heatAlpha(v, false)).toBe(255);
	});

	it('rises with the value in bright mode, from a fifth to full at 0.15', () => {
		const alphas = [0.001, 0.05, 0.1, 0.14].map((v) => heatAlpha(v, true));
		expect(alphas).toEqual([...alphas].sort((a, b) => a - b));
		expect(alphas[0]).toBeGreaterThanOrEqual(0.2 * 255);
		expect(alphas.at(-1)).toBeLessThan(255);
		expect(heatAlpha(0.15, true)).toBe(255);
		expect(heatAlpha(1, true)).toBe(255);
	});

	it('bakes that alpha into the strip, and leaves an empty cell clear', () => {
		let data: ArrayLike<number> = [];
		const ctx = {
			createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
			putImageData: (img: ImageData) => (data = img.data)
		};
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
			ctx as unknown as CanvasRenderingContext2D
		);
		const grid = { values: new Float32Array([0, 0.01, 1]), nCols: 3, nRows: 1 };
		const alphas = () => [data[3], data[7], data[11]];
		bakeStrip(grid, true);
		expect(alphas()).toEqual([0, heatAlpha(0.01, true), 255]);
		bakeStrip(grid, false);
		expect(alphas()).toEqual([0, 255, 255]);
		vi.restoreAllMocks();
	});
});

describe('columnCountAt', () => {
	it('is metres-per-column, not a cap on the route', () => {
		expect(columnCountAt(82.4, 20)).toBe(4120);
		expect(columnCountAt(1, 20)).toBe(50);
	});

	it('never returns less than one column', () => {
		expect(columnCountAt(0, 20)).toBe(1);
	});
});

describe('speedAtQuantile', () => {
	it('interpolates inside the bucket that crosses the quantile', () => {
		// Half the mass below 40, all of it below 60.
		const cdf = [0, 0, 0.5, 1, 1, 1];
		expect(speedAtQuantile(cdf, EDGES, 0.5)).toBeCloseTo(40, 6);
		expect(speedAtQuantile(cdf, EDGES, 0.75)).toBeCloseTo(50, 6);
	});

	it('returns 0 for a column with no distribution', () => {
		expect(speedAtQuantile([0, 0, 0, 0, 0, 0], EDGES, 0.5)).toBe(0);
	});
});

describe('buildCorridor', () => {
	const positions = [pos(0, 2), pos(0.5, 2), pos(1.0, 3)];

	it('samples at the requested metres per column', () => {
		const c = buildCorridor(positions, EDGES, 1.0, 20);
		expect(c.grid.nCols).toBe(50);
		expect(c.colM).toBe(20);
	});

	it('reports the real column width once the column cap is reached', () => {
		// 500 km at 20 m would be 25,000 columns; the cap makes them wider.
		const c = buildCorridor(positions, EDGES, 500, 20);
		expect(c.grid.nCols).toBe(MAX_STRIP_COLUMNS);
		expect(c.colM * c.grid.nCols).toBeCloseTo(500_000, 6);
	});

	it('crops the speed axis to the traffic', () => {
		// 2 km/h buckets to 100, all the mass in the 40-42 one: p90 lands at 41.8,
		// so the axis stops just above it instead of carrying 58 empty buckets.
		const fine = Array.from({ length: 51 }, (_, k) => k * 2);
		const cdf = fine.map((_, k) => (k <= 20 ? 0 : 1));
		const c = buildCorridor([{ pos: 0, cum_km: 0, n: 50, t: 150, cdf }], fine, 0.1, 20);
		expect(c.topKmh).toBeGreaterThanOrEqual(41.8);
		expect(c.topKmh).toBeLessThan(50);
		expect(c.grid.nRows).toBeLessThan(fine.length - 1);
	});

	it('keeps the device on the axis when it outran the corridor', () => {
		const c = buildCorridor(positions, EDGES, 1.0, 20, 95);
		expect(c.topKmh).toBeGreaterThanOrEqual(95);
	});

	it('leaves columns with no position within the gap empty', () => {
		// One position at 0 km, a 10 km route: the far end has nothing to show.
		const c = buildCorridor([pos(0, 2)], EDGES, 10, 20);
		expect(c.stats.n[0]).toBe(100);
		expect(c.stats.n[c.grid.nCols - 1]).toBe(0);
		let mass = 0;
		for (let r = 0; r < c.grid.nRows; r++)
			mass += c.grid.values[r * c.grid.nCols + (c.grid.nCols - 1)];
		expect(mass).toBe(0);
	});

	it('carries per-column percentiles, ordered', () => {
		const c = buildCorridor([pos(0, 2)], EDGES, 0.1, 20);
		expect(c.stats.p10[0]).toBeLessThanOrEqual(c.stats.p50[0]);
		expect(c.stats.p50[0]).toBeLessThanOrEqual(c.stats.p90[0]);
	});
});

describe('sectionsFromProfile', () => {
	const COL_M = 20;

	/** 3 km fast, 300 m of slow, 3 km fast: one boundary in the middle of the dip. */
	function profile() {
		const cols = 330;
		const p50 = new Float64Array(cols).fill(120);
		const n = new Int32Array(cols).fill(200);
		for (let i = 150; i < 165; i++) p50[i] = 8;
		return { p50, n };
	}

	it('splits at the middle of a slow run', () => {
		const { p50, n } = profile();
		const s = sectionsFromProfile(p50, n, COL_M);
		expect(s.length).toBe(2);
		expect(s[0].km1).toBeCloseTo(s[1].km0, 6);
		expect(s[0].km1).toBeGreaterThan(2.9);
		expect(s[0].km1).toBeLessThan(3.4);
		expect(s[0].kind).toBe('fast');
	});

	it('does not split on a data hole', () => {
		// Same shape, but the dip is absence of history rather than slow traffic.
		const { p50, n } = profile();
		for (let i = 150; i < 165; i++) {
			p50[i] = 0;
			n[i] = 0;
		}
		const s = sectionsFromProfile(p50, n, COL_M);
		expect(s.length).toBe(1);
	});

	it('ignores a dip too short to be a stop', () => {
		const { p50, n } = profile();
		for (let i = 150; i < 165; i++) p50[i] = 120;
		p50[157] = 5; // 20 m, under minSlowM
		expect(sectionsFromProfile(p50, n, COL_M).length).toBe(1);
	});

	it('covers the corridor end to end with no gaps', () => {
		const { p50, n } = profile();
		const s = sectionsFromProfile(p50, n, COL_M);
		expect(s[0].c0).toBe(0);
		expect(s[s.length - 1].c1).toBe(p50.length);
		for (let i = 1; i < s.length; i++) expect(s[i].c0).toBe(s[i - 1].c1);
	});
});

describe('windowFor', () => {
	const sections: Section[] = [
		{ c0: 0, c1: 390, km0: 0, km1: 7.8, vmax: 125, kind: 'fast' },
		{ c0: 390, c1: 1385, km0: 7.8, km1: 27.7, vmax: 120, kind: 'fast' },
		{ c0: 1385, c1: 3920, km0: 27.7, km1: 78.4, vmax: 139, kind: 'fast' }
	];

	it('anchors the position where it is told to', () => {
		const [a, b] = windowFor(40, 'follow', sections, 82.4, 4, 0.35);
		expect(40 - a).toBeCloseTo(1.4, 6);
		expect(b - 40).toBeCloseTo(2.6, 6);
	});

	it('puts the device in the middle by default', () => {
		const [a, b] = windowFor(40, 'follow', sections, 82.4, 4);
		expect(40 - a).toBeCloseTo(2, 6);
		expect(b - 40).toBeCloseTo(2, 6);
	});

	it('fits a section shorter than the cap whole, with padding', () => {
		// 27.7 to 30.0 km is 2.3 km, under the 6 km cap, so the window is the
		// section itself rather than a span scrolling through it.
		const short: Section[] = [{ c0: 1385, c1: 1500, km0: 27.7, km1: 30, vmax: 90, kind: 'fast' }];
		const [a, b] = windowFor(28, 'section', short, 82.4);
		expect(a).toBeLessThan(27.7);
		expect(b).toBeGreaterThan(30);
		expect(b - a).toBeLessThan(2.3 + 0.5);
	});

	it('scrolls a section longer than the cap even when it looks short', () => {
		// 7.8 km against a 6 km cap: this one scrolls, it does not fit.
		const [a, b] = windowFor(3, 'section', sections, 82.4);
		expect(b - a).toBeCloseTo(6, 6);
		expect(a).toBeGreaterThanOrEqual(-6 * 0.18);
	});

	it('scrolls inside a section too long to fit', () => {
		const [a, b] = windowFor(40, 'section', sections, 82.4);
		expect(b - a).toBeCloseTo(6, 6);
		expect(a).toBeGreaterThan(27.7);
		expect(b).toBeLessThan(78.4);
	});

	it('peeks past the boundary it is approaching, but no further', () => {
		const [, b] = windowFor(78.3, 'section', sections, 82.4);
		expect(b).toBeGreaterThan(78.4);
		expect(b).toBeLessThanOrEqual(78.4 + 6 * 0.18 + 1e-9);
	});

	it('whole route ignores the sections', () => {
		expect(windowFor(40, 'whole', sections, 82.4)).toEqual([0, 82.4]);
	});

	it('holds the anchor at either end of the corridor rather than clamping', () => {
		// Live the corridor is the trail plus one prediction horizon, so its far end
		// is inside the window for most of a journey. Clamping there would slide the
		// marker off its anchor and the view would ratchet; the window runs past the
		// end instead and the part with no corridor behind it draws blank.
		const [a0, b0] = windowFor(0.4, 'follow', sections, 82.4, 4);
		expect(a0).toBeCloseTo(-1.6, 6);
		expect(b0).toBeCloseTo(2.4, 6);
		const [a1, b1] = windowFor(82.2, 'follow', sections, 82.4, 4);
		expect(a1).toBeCloseTo(80.2, 6);
		expect(b1).toBeCloseTo(84.2, 6);
	});

	it('keeps the anchor even when the corridor is shorter than the span', () => {
		const [a, b] = windowFor(0.8, 'follow', [], 1.5, 4);
		expect(0.8 - a).toBeCloseTo(2, 6);
		expect(b - 0.8).toBeCloseTo(2, 6);
	});
});

describe('sectionAtKm', () => {
	const sections: Section[] = [
		{ c0: 0, c1: 390, km0: 0, km1: 7.8, vmax: 125, kind: 'fast' },
		{ c0: 390, c1: 1385, km0: 7.8, km1: 27.7, vmax: 120, kind: 'fast' }
	];

	it('finds the section a position is inside', () => {
		expect(sectionAtKm(sections, 3)?.km1).toBe(7.8);
		expect(sectionAtKm(sections, 7.8)?.km0).toBe(7.8);
	});

	it('clamps past either end rather than returning nothing', () => {
		expect(sectionAtKm(sections, -1)?.km0).toBe(0);
		expect(sectionAtKm(sections, 99)?.km1).toBe(27.7);
		expect(sectionAtKm([], 5)).toBeNull();
	});
});

describe('DEFAULT_COL_M', () => {
	it('is finer than a res-12 cell is wide', () => {
		expect(DEFAULT_COL_M).toBeLessThanOrEqual(20);
	});
});

describe('bucketAt and shareBelow', () => {
	// 100 fixes: 25 below 20 km/h, 50 in 20-40, 25 in 60-80.
	const cdf = [0, 25, 75, 75, 100, 100];

	it('names the bucket under a speed with its share and the share below it', () => {
		expect(bucketAt(cdf, EDGES, 30)).toEqual({ lo: 20, hi: 40, share: 0.5, below: 0.25 });
		expect(bucketAt(cdf, EDGES, 50)).toEqual({ lo: 40, hi: 60, share: 0, below: 0.75 });
	});

	it('has no bucket off the edges or for an empty CDF', () => {
		expect(bucketAt(cdf, EDGES, 100)).toBeNull();
		expect(bucketAt(cdf, EDGES, -1)).toBeNull();
		expect(bucketAt([0, 0, 0, 0, 0, 0], EDGES, 30)).toBeNull();
	});

	it('reads the share below by interpolation inside the bucket', () => {
		expect(shareBelow(cdf, EDGES, 30)).toBeCloseTo(0.5, 9);
		expect(shareBelow(cdf, EDGES, 0)).toBe(0);
		expect(shareBelow(cdf, EDGES, 500)).toBe(1);
		expect(shareBelow([0, 0, 0, 0, 0, 0], EDGES, 30)).toBeNull();
	});
});

describe('foldColumns', () => {
	it('is one column per 20 m, but no finer than the positions lie apart', () => {
		const every = (km: number) => Array.from({ length: 100 }, (_, i) => i * km);
		expect(foldColumns(every(0.01), 1)).toBe(50);
		expect(foldColumns(every(0.1), 10)).toBe(100);
		expect(foldColumns([0.5], 1)).toBe(1);
	});
});
