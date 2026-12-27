import { describe, it, expect } from 'vitest';
import { pictureEnds, splitRuns, thin } from '$lib/picture/track';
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
	it('are the ends of the drawn line, none without one', () => {
		const fixes = north(51, 100);
		expect(pictureEnds(fixes)!.map((p) => p.lat)).toEqual([fixes[0].lat, fixes[50].lat]);
		expect(pictureEnds([])).toBeNull();
	});
});
