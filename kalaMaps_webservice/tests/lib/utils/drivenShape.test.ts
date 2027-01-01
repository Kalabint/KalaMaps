import { describe, expect, it } from 'vitest';
import { roundBends, shapeIdx } from '$lib/utils/drivenShape';

const LAT = 47;
const KX = 111_320 * Math.cos((LAT * Math.PI) / 180);
/** A point `x` m east and `y` m north of an invented origin. */
const at = (x: number, y: number): [number, number] => [8 + x / KX, LAT + y / 110_540];
const metres = ([lon, lat]: number[]) => [(lon - 8) * KX, (lat - LAT) * 110_540];
const heading = (a: number[], b: number[]) => {
	const [p, q] = [metres(a), metres(b)];
	return (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;
};
/** The largest change of direction between two neighbouring pieces, degrees. */
const sharpest = (line: number[][]) =>
	Math.max(
		0,
		...line.slice(2).map((c, i) => {
			const d = Math.abs(heading(line[i + 1], c) - heading(line[i], line[i + 1])) % 360;
			return Math.min(d, 360 - d);
		})
	);
const joined = (hops: [number, number][][]) => [hops[0][0], ...hops.flatMap((h) => h.slice(1))];
const steady = (n: number) => Array<number>(n).fill(30);

// A quarter turn of 20 m radius, a fix every 7 m or so.
const bend = [0, 22.5, 45, 67.5, 90].map((d) => {
	const r = (d * Math.PI) / 180;
	return at(20 * Math.sin(r), 20 - 20 * Math.cos(r));
});
const turn = [at(-60, 0), at(-30, 0), ...bend, at(20, 50), at(20, 80)];

describe('shapeIdx', () => {
	it('keeps every fix of a bend and only the ends of the straights', () => {
		// at(-30, 0) and at(20, 50) lie on the straights.
		expect(shapeIdx(turn, steady(turn.length))).toEqual([0, 2, 3, 4, 5, 6, 8]);
	});

	it('keeps both fixes of a step in speed on a straight', () => {
		const line = [0, 100, 200, 300, 400].map((x) => at(x, 0));
		expect(shapeIdx(line, [50, 50, 80, 80, 80])).toEqual([0, 1, 2, 4]);
	});

	it('takes the scatter of a car standing as one place', () => {
		const standing = Array.from({ length: 40 }, (_, i) => at(100 + (i % 3), i % 2));
		const line = [at(0, 0), ...standing, at(200, 0)];
		expect(shapeIdx(line, steady(line.length)).length).toBeLessThanOrEqual(4);
	});
});

describe('roundBends', () => {
	it('goes through every fix, in pieces of a few degrees', () => {
		const coords = shapeIdx(turn, steady(turn.length)).map((i) => turn[i]);
		const hops = roundBends(coords);
		expect(hops.map((h) => [h[0], h.at(-1)])).toEqual(coords.slice(1).map((c, i) => [coords[i], c]));
		expect(sharpest(coords)).toBeGreaterThan(20);
		expect(sharpest(joined(hops))).toBeLessThan(8);
	});

	it('leaves a straight as two points', () => {
		expect(roundBends([at(0, 0), at(50, 0), at(90, 0)]).map((h) => h.length)).toEqual([2, 2]);
	});

	it('does not bow a long straight before a tight bend', () => {
		const [straight] = roundBends([at(0, 0), at(500, 0), at(505, 4)]);
		for (const p of straight) expect(Math.abs(metres(p)[1])).toBeLessThan(0.5);
	});

	it('grows no loop where the way turns back or zigzags at walking pace', () => {
		const walk = [at(0, 0), at(4, 3), at(8, 0), at(12, 3), at(6, 3.5), at(16, 3)];
		for (const p of joined(roundBends(walk))) {
			const [x, y] = metres(p);
			expect(x).toBeGreaterThan(-1);
			expect(x).toBeLessThan(17);
			expect(y).toBeGreaterThan(-1.5);
			expect(y).toBeLessThan(5);
		}
		expect(roundBends([at(0, 0), at(10, 0), at(2, 0)]).map((h) => h.length)).toEqual([2, 2]);
	});
});
