import { describe, expect, it } from 'vitest';
import { Field, type FlowCell, type FlowMode, type Particle } from '$lib/utils/flow/swarm';
import { flowColor } from '$lib/utils/flow/colour';

// Invented roads, in metres east and north of a made-up origin.
const ORIGIN: [number, number] = [8, 47];
const KX = 111_320 * Math.cos((ORIGIN[1] * Math.PI) / 180);
const SPACING = 18;

type Spec = [bearing: number, kmh: number, count: number, perFix?: number];
const cell = (x: number, y: number, ...modes: Spec[]): FlowCell => [
	ORIGIN[0] + x / KX,
	ORIGIN[1] + y / 111_320,
	modes.map(([bearing, kmh, count, perFix = 1]): FlowMode => [bearing, kmh, count, perFix, 1])
];
/** A straight road from (x, y) towards a bearing, one cell each spacing. */
function road(x: number, y: number, bearing: number, length: number, ...modes: Spec[]) {
	const cells: FlowCell[] = [];
	const r = (bearing * Math.PI) / 180;
	for (let d = 0; d <= length; d += SPACING)
		cells.push(cell(x + d * Math.sin(r), y + d * Math.cos(r), ...modes));
	return cells;
}
const field = (cells: FlowCell[]) => new Field(cells, ORIGIN, SPACING);
const particle = (x: number, y: number, bearing: number, kmh: number): Particle => ({
	x,
	y,
	heading: (bearing * Math.PI) / 180,
	kmh,
	age: 0
});
/** Where it goes, until the field ends or `steps` are made. */
function walk(f: Field, p: Particle, steps = 200) {
	const at: { x: number; y: number; kmh: number }[] = [];
	for (let i = 0; i < steps && f.advance(p) !== null; i++) at.push({ x: p.x, y: p.y, kmh: p.kmh });
	return at;
}
function seeded(seed: number) {
	return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

describe('the walk', () => {
	it('goes round a small loop beside a fast road, not out onto it', () => {
		const radius = 40;
		const loop: FlowCell[] = [];
		for (let a = 0; a < 360; a += 22.5) {
			const r = (a * Math.PI) / 180;
			loop.push(cell(radius * Math.sin(r), radius * Math.cos(r), [(a + 90) % 360, 30, 6]));
		}
		const fast = road(-450, radius + 40, 90, 900, [90, 120, 80]);
		// Some four rounds.
		const at = walk(field([...loop, ...fast]), particle(0, radius, 90, 30), 40);
		expect(at).toHaveLength(40);
		for (const p of at) expect(Math.abs(Math.hypot(p.x, p.y) - radius)).toBeLessThan(14);
		expect(new Set(at.map((p) => `${p.x > 0},${p.y > 0}`)).size).toBe(4);
	});

	it('takes both ways at a fork, some particles each', () => {
		const f = field([
			...road(0, 0, 90, 450, [90, 60, 30]),
			...road(466, 9, 60, 450, [60, 60, 20]),
			...road(466, -9, 120, 450, [120, 60, 20])
		]);
		const random = seeded(7);
		const ends = Array.from({ length: 60 }, () => walk(f, f.start(random)!).at(-1))
			.filter((p) => p && p.x > 650)
			.map((p) => Math.sign(p!.y));
		expect(ends.filter((s) => s > 0).length).toBeGreaterThan(5);
		expect(ends.filter((s) => s < 0).length).toBeGreaterThan(5);
	});

	it('never mixes opposite directions, nor their speeds', () => {
		const f = field(road(0, 0, 90, 900, [90, 80, 10], [270, 20, 30]));
		let x = 100;
		for (const p of walk(f, particle(x, 0, 90, 80), 25)) {
			expect(p.x).toBeGreaterThan(x);
			expect(p.kmh).toBeCloseTo(80);
			x = p.x;
		}
		expect(x).toBeGreaterThan(600);
		expect(walk(f, particle(800, 0, 270, 20), 10).at(-1)!.x).toBeLessThan(600);
	});

	it('follows a road whose evidence lies in two direction bins', () => {
		const r = (120 * Math.PI) / 180;
		const through = road(0, 0, 120, 540, [105, 50, 2], [135, 50, 2]);
		const side = road(270 * Math.sin(r), 270 * Math.cos(r) - SPACING, 180, 270, [180, 50, 5]);
		const end = walk(field([...through, ...side]), particle(0, 0, 120, 50)).at(-1)!;
		expect(end.x).toBeGreaterThan(420);
	});

	it('is not slowed by a stretch of standing cars', () => {
		const f = field([
			...road(0, 0, 90, 270, [90, 50, 10]),
			...road(288, 0, 90, 90, [90, 1, 20, 60]),
			...road(396, 0, 90, 270, [90, 50, 10])
		]);
		const at = walk(f, particle(0, 0, 90, 50));
		expect(at.at(-1)!.x).toBeGreaterThan(600);
		for (const p of at) expect(p.kmh).toBeCloseTo(50);
	});

	it('ends at a dead end, and does not leap to the road beyond it', () => {
		const f = field([...road(0, 0, 90, 360, [90, 50, 10]), ...road(450, 0, 90, 360, [90, 50, 8])]);
		const p = particle(0, 0, 90, 50);
		walk(f, p);
		expect(p.x).toBeLessThan(380);
		expect(f.advance(p)).toBeNull();
	});
});

describe('where particles start', () => {
	/** A road of `cells` cells, each with one mode of `count` contributions. */
	const some = (cells: number, count: number, y: number, perFix = 1) =>
		road(0, y, 90, (cells - 1) * SPACING, [90, 50, count, perFix]);

	it.each([
		['modes of five where there are twenty', [30, 10, 5], 30],
		['modes of three where those are few', [10, 25, 5], 35],
		['any where both are', [3, 4, 5], 12]
	])('on %s', (_, [fives, threes, ones], size) => {
		const f = field([...some(fives, 5, 0), ...some(threes, 3, 200), ...some(ones, 1, 400)]);
		expect(f.size).toBe(size);
	});

	it('not on standing cars, and nowhere without any mode', () => {
		expect(field(some(30, 9, 0, 60)).start()).toBeNull();
		expect(field([]).start()).toBeNull();
	});
});

describe('flowColor', () => {
	it('lifts the dark end of the scale so a crawl shows on the darkened map', () => {
		const luma = ([r, g, b]: number[]) => 0.3 * r + 0.55 * g + 0.15 * b;
		expect(luma(flowColor(3))).toBeGreaterThan(90);
		expect(flowColor(120)).toEqual(expect.arrayContaining([248]));
	});
});
