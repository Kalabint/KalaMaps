import { describe, it, expect } from 'vitest';
import { inCircles, pictureEnds, splitRuns, thin } from '$lib/picture/track';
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

describe('a Privacy circle', () => {
	const fixes = north(51, 100);
	const metres = (p: { lat: number }) => (p.lat - 47) / LAT_M;
	const at = (m: number, radiusM = 300) => ({ lat: 47 + m * LAT_M, lon: 1, radiusM });

	it('breaks the line, keeps nothing inside and counts no way there', () => {
		const around = [at(2500)];
		const runs = splitRuns(fixes, around);
		expect(runs).toHaveLength(2);
		expect(runs.flat().some((p) => inCircles(p, around))).toBe(false);
		expect(runs[1][0].way).toBeCloseTo(runs[0][runs[0].length - 1].way);
	});

	it('moves the ends to what is drawn', () => {
		const [a, b] = pictureEnds(fixes, [at(0, 350)])!;
		expect(metres(a)).toBeCloseTo(400, 0);
		expect(metres(b)).toBeCloseTo(5000, 0);
		expect(pictureEnds(fixes)!.map((p) => p.lat)).toEqual([fixes[0].lat, fixes[50].lat]);
	});

	it('leaves no ends of a drive wholly inside', () => {
		expect(pictureEnds(north(20, 3), [at(0)])).toBeNull();
		expect(pictureEnds([])).toBeNull();
	});
});
