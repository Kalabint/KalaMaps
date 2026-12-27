import { describe, it, expect } from 'vitest';
import {
	hideEnds,
	pictureEnds,
	splitRuns,
	thin,
	trimLength
} from '$lib/picture/track';
import { LAT_M, north } from './fixes';

const ends = (runs: ReturnType<typeof splitRuns>) => [
	runs[0][0].way,
	runs[runs.length - 1][runs[runs.length - 1].length - 1].way
];

describe('splitRuns', () => {
	it('keeps a silence with ground covered as a gap and counts the way across it', () => {
		const a = north(20, 100);
		const b = north(20, 100, { lat: 47 + 5000 * LAT_M, t: 600_000 });
		const runs = splitRuns([...a, ...b]);
		expect(runs.map((r) => r.length)).toEqual([20, 20]);
		expect(ends(runs)[1]).toBeCloseTo(6900, -1);
	});

	it('does not break at a stand, however long', () => {
		const a = north(10, 100);
		const rest = north(10, 100, { lat: 47 + 900 * LAT_M, t: 3_600_000 });
		expect(splitRuns([...a, ...rest])).toHaveLength(1);
	});

	it('drops a lone far position and its way', () => {
		const fixes = north(30, 100);
		fixes[15] = { ...fixes[15], lat: fixes[15].lat + 0.5, lng: 2 };
		const runs = splitRuns(fixes);
		expect(runs.map((r) => r.length)).toEqual([15, 14]);
		expect(Math.max(...runs.flat().map((p) => p.lng))).toBe(1);
		expect(ends(runs)[1]).toBeLessThan(2900);
	});

	it('keeps a tracker that sends rarely in one line', () => {
		expect(splitRuns(north(20, 3000, { stepS: 180, speed: 60 }))).toHaveLength(1);
	});

	it('counts no way for the wander of a stand', () => {
		const stand = north(50, 5, { speed: 0 });
		expect(ends(splitRuns(stand))[1]).toBe(0);
	});
});

describe('hideEnds', () => {
	it('cuts exactly 300 m from both ends', () => {
		const runs = splitRuns(north(51, 100));
		const [from, to] = ends(hideEnds(runs));
		expect(from).toBeCloseTo(300, 6);
		expect(to).toBeCloseTo(ends(runs)[1] - 300, 6);
	});

	it('cuts between two fixes where the 300 m fall', () => {
		const fixes = north(11, 1000, { stepS: 50 });
		const cut = hideEnds(splitRuns(fixes))[0];
		expect((cut[0].lat - fixes[0].lat) / LAT_M).toBeCloseTo(300, 0);
		expect((fixes[10].lat - cut[cut.length - 1].lat) / LAT_M).toBeCloseTo(300, 0);
	});

	it('takes a fifth from each end of a short drive, so most of it stays', () => {
		expect(trimLength(500)).toBe(100);
		const [from, to] = ends(hideEnds(splitRuns(north(11, 20, { speed: 20 }))));
		expect(from).toBeCloseTo(40, 0);
		expect(to).toBeCloseTo(160, 0);
	});

	it('leaves the middle of a drive shorter than the trim', () => {
		const [from, to] = ends(hideEnds(splitRuns(north(2, 150, { speed: 30, stepS: 20 }))));
		expect(from).toBeCloseTo(30, 0);
		expect(to).toBeCloseTo(120, 0);
	});

	it('keeps a gap a gap and drops a run that lies wholly inside the cut', () => {
		const a = north(3, 50);
		const b = north(30, 100, { lat: 47 + 2000 * LAT_M, t: 600_000 });
		const c = north(30, 100, { lat: 47 + 7000 * LAT_M, t: 1_800_000 });
		const runs = hideEnds(splitRuns([...a, ...b, ...c]));
		expect(runs).toHaveLength(2);
		expect(runs[0][0].way).toBeGreaterThanOrEqual(300);
	});

	it('has nothing to cut from an empty drive', () => {
		expect(hideEnds([])).toEqual([]);
	});
});

describe('thin', () => {
	const line = Array.from({ length: 4000 }, (_, i) => ({ x: i / 20, y: 0, kmh: 80 }));

	it('keeps about two points per pixel at most', () => {
		const noisy = line.map((p, i) => ({ ...p, kmh: 80 + ((i * 7) % 11) }));
		expect(thin(noisy, 2).length).toBeLessThan(2 * 200);
	});

	it('keeps the stop, the top speed, a spike and both ends', () => {
		const run = line.map((p) => ({ ...p }));
		run[1001].kmh = 0;
		run[1502].kmh = 190;
		run[2003].y = 40;
		const out = thin(run, 2);
		for (const p of [run[0], run[1001], run[1502], run[2003], run[3999]]) expect(out).toContain(p);
		expect(out.map((p) => p.x)).toEqual(out.map((p) => p.x).sort((a, b) => a - b));
	});
});

describe('pictureEnds', () => {
	const fixes = north(51, 100);
	const metres = (p: { lat: number }) => (p.lat - 47) / LAT_M;

	it('are the true ends with start and end shown', () => {
		const [a, b] = pictureEnds(fixes, false)!;
		expect([a.lat, b.lat]).toEqual([fixes[0].lat, fixes[50].lat]);
	});

	it('are the ends of the cut line with start and end hidden', () => {
		const [a, b] = pictureEnds(fixes, true)!;
		expect(metres(a)).toBeCloseTo(300, 0);
		expect(metres(b)).toBeCloseTo(4700, 0);
	});

	it('names no spot of a drive that covered no way while hiding', () => {
		const stand = north(20, 3, { speed: 0 });
		expect(pictureEnds(stand, true)).toBeNull();
		expect(pictureEnds(stand, false)).not.toBeNull();
		expect(pictureEnds([], true)).toBeNull();
	});
});
