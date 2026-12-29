import { describe, expect, it } from 'vitest';
import { buildTile, Field, type FlowCell, type FlowMode, type Particle } from '$lib/utils/flow/swarm';
import { flowColor } from '$lib/utils/flow/colour';
import { metresPerWorld, worldX, worldY } from '$lib/utils/flow/view';

// Invented roads, in metres east and north of a made-up origin.
const ORIGIN: [number, number] = [8, 47];
const SPACING = 18;
const Z = 13;

/** Longitude and latitude of a point in metres from an origin. */
const lonLat = (x: number, y: number, [lon, lat] = ORIGIN): [number, number] => [
	lon + x / (111_320 * Math.cos((lat * Math.PI) / 180)),
	lat + y / 111_320
];
/** The same in world units, and back. */
const world = (x: number, y: number, origin = ORIGIN) => {
	const [lon, lat] = lonLat(x, y, origin);
	return { x: worldX(lon), y: worldY(lat) };
};
const metres = (p: { x: number; y: number }, [lon, lat] = ORIGIN) => ({
	x: (p.x - worldX(lon)) * metresPerWorld(worldY(lat)),
	y: (worldY(lat) - p.y) * metresPerWorld(worldY(lat))
});

type Spec = [bearing: number, kmh: number, count: number, perFix?: number];
const cell = (x: number, y: number, ...modes: Spec[]): FlowCell => [
	...lonLat(x, y),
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
/** The tiles the cells lie in, each with its own. */
function tiles(cells: FlowCell[]) {
	const by = new Map<string, FlowCell[]>();
	for (const c of cells) {
		const at = `${Math.floor(worldX(c[0]) * 2 ** Z)}/${Math.floor(worldY(c[1]) * 2 ** Z)}`;
		by.set(at, [...(by.get(at) ?? []), c]);
	}
	return [...by].map(([at, own]) => {
		const [x, y] = at.split('/').map(Number);
		return buildTile(own, Z, x, y, true);
	});
}
function field(cells: FlowCell[]) {
	const f = new Field(Z, true);
	for (const tile of tiles(cells)) f.add(tile);
	return f;
}
const particle = (x: number, y: number, bearing: number, kmh: number): Particle => ({
	...world(x, y),
	heading: (bearing * Math.PI) / 180,
	kmh,
	age: 0
});
/** Where it goes, until the field ends or `steps` are made. */
function walk(f: Field, p: Particle, steps = 200) {
	const at: { x: number; y: number; kmh: number }[] = [];
	for (let i = 0; i < steps && f.advance(p) !== null; i++)
		at.push({ ...metres(p), kmh: p.kmh });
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
		expect(metres(p).x).toBeLessThan(380);
		expect(f.advance(p)).toBeNull();
	});
});

describe('tiles', () => {
	// A road over the border of two tiles.
	const border = (Math.floor(worldX(ORIGIN[0]) * 2 ** Z) + 1) / 2 ** Z;
	const off = (border - worldX(ORIGIN[0])) * metresPerWorld(worldY(ORIGIN[1]));
	const [west, east] = tiles(road(off - 450, 0, 90, 900, [90, 50, 9]));

	it('are walked into once added, and no further once dropped', () => {
		const f = new Field(Z, true);
		f.add(west);
		const from = () => particle(off - 300, 0, 90, 50);
		expect(walk(f, from()).at(-1)!.x).toBeLessThan(off + 20);
		f.add(east);
		expect(walk(f, from()).at(-1)!.x).toBeGreaterThan(off + 400);
		f.remove(east);
		expect(walk(f, from()).at(-1)!.x).toBeLessThan(off + 20);
		expect(f.covers(world(off + 100, 0).x, world(off + 100, 0).y)).toBe(false);
	});

	it('take particles only inside the polygon they are aimed at', () => {
		const f = field(road(0, 0, 90, 900, [90, 50, 9]));
		const all = f.size;
		const a = world(-10, -100);
		const b = world(300, 100);
		f.aim([a.x, a.y, b.x, a.y, b.x, b.y, a.x, b.y]);
		expect(f.size).toBeGreaterThan(all / 4);
		expect(f.size).toBeLessThan(all / 2);
		const random = seeded(3);
		for (let i = 0; i < 100; i++) expect(metres(f.start(random)!).x).toBeLessThan(320);
	});

	it.each([47, 70])('find in their buckets what a look at every cell finds, at %i north', (lat) => {
		const here: [number, number] = [8, lat];
		const random = seeded(11);
		const spread = () => (random() - 0.5) * 600;
		const cells = Array.from({ length: 900 }, (): FlowCell => {
			return [...lonLat(spread(), spread(), here), [[90, 50, 9, 1, 1]]];
		});
		const f = new Field(Z, true);
		for (const tile of tiles(cells)) f.add(tile);
		const nodes = cells.map(([lon, la]) => ({ x: worldX(lon), y: worldY(la) }));
		const reach = 0.64 * 19;
		let found = 0;
		for (let i = 0; i < 2000; i++) {
			const p = world(spread(), spread(), here);
			const scale = metresPerWorld(p.y);
			const near = Math.min(...nodes.map((n) => Math.hypot(n.x - p.x, n.y - p.y))) * scale;
			const hit = f['cellAt'](p.x, p.y, reach / scale) as boolean;
			expect(hit).toBe(near < reach);
			if (!hit) continue;
			found++;
			const tile = f['hit']!;
			const c = f['cell'];
			expect(Math.hypot(tile.px[c] - p.x, tile.py[c] - p.y) * scale).toBeCloseTo(near, 6);
		}
		expect(found).toBeGreaterThan(300);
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

describe('the longer ways', () => {
	const road90 = (x: number, length: number, kmh = 80) => road(x, 0, 90, length, [90, kmh, 9]);

	it('goes over a gap in the time it takes, and comes out on the same heading', () => {
		const f = field([...road90(0, 400), ...road90(2300, 400)]);
		const p = particle(400, 0, 90, 80);
		expect(f.advance(p)).toBeNull();
		const seconds = f.across(p)!;
		const at = metres(p);
		expect(at.x).toBeGreaterThan(2250);
		expect(at.x).toBeLessThan(2350);
		expect(Math.abs(at.y)).toBeLessThan(15);
		expect(p.heading).toBeCloseTo(Math.PI / 2);
		expect(seconds).toBeCloseTo(((at.x - 400) / 80) * 3.6, 0);
		expect(p.age).toBe(seconds);
	});

	it('goes over none to the side, none too long for its speed, none onto a much slower road', () => {
		const aside = field([...road90(0, 400), ...road(900, 250, 90, 400, [90, 80, 9])]);
		expect(aside.across(particle(400, 0, 90, 80))).toBeNull();
		const far = field([...road90(0, 400), ...road90(3600, 400)]);
		expect(far.across(particle(400, 0, 90, 80))).toBeNull();
		const slow = field([...road90(0, 400, 30), ...road90(900, 400, 30)]);
		expect(slow.across(particle(400, 0, 90, 30))).toBeNull();
		const crawling = field([...road90(0, 400), ...road90(900, 400, 20)]);
		expect(crawling.across(particle(400, 0, 90, 80))).toBeNull();
	});

	it('moves a new particle back to where its road begins, but not out of the area', () => {
		const f = field(road90(0, 900));
		const p = particle(600, 0, 90, 80);
		const everywhere = [0, 0, 1, 0, 1, 1, 0, 1];
		const way = f.upstream(p, everywhere);
		// The way there leads back over the point it was started on.
		expect(metres(way[0]).x).toBeCloseTo(600);
		expect(metres(way.at(-1)!).x).toBeLessThan(80);
		expect(metres(p).x).toBeLessThan(40);
		expect(metres(p).x).toBeGreaterThan(-20);
		expect(p.heading).toBeCloseTo(Math.PI / 2);
		expect(p.age).toBe(0);
		const q = particle(600, 0, 90, 80);
		const west = world(300, 500);
		const east = world(1000, -500);
		f.upstream(q, [west.x, west.y, east.x, west.y, east.x, east.y, west.x, east.y]);
		expect(metres(q).x).toBeGreaterThan(299);
		expect(metres(q).x).toBeLessThan(340);
	});
});
