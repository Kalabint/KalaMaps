import { describe, expect, it } from 'vitest';
import {
	buildStreams,
	packStreams,
	flowColor,
	type FlowCell,
	type Stream
} from '$lib/utils/flow/streams';

// An invented road grid, in metres east and north of a made-up origin.
const LAT0 = 47;
const LON0 = 8;
const KX = 111_320 * Math.cos((LAT0 * Math.PI) / 180);
const at = (x: number, y: number): [number, number] => [LON0 + x / KX, LAT0 + y / 111_320];
const metres = ([lon, lat]: [number, number]) => [(lon - LON0) * KX, (lat - LAT0) * 111_320];

type Modes = [number, number, number][];
const cell = (x: number, y: number, ...modes: Modes): FlowCell => [...at(x, y), modes];
const SPACING = 18;
const OPTIONS = { spacingM: SPACING, laneOffsetM: 5, maxStreams: 100, maxPoints: 10_000 };

/** A straight road from (x, y) towards a bearing, one cell each spacing. */
function road(x: number, y: number, bearing: number, length: number, ...modes: Modes) {
	const cells: FlowCell[] = [];
	const r = (bearing * Math.PI) / 180;
	for (let d = 0; d <= length; d += SPACING)
		cells.push(cell(x + d * Math.sin(r), y + d * Math.cos(r), ...modes));
	return cells;
}
const ends = (s: Stream) => [metres(s.path[0]), metres(s.path[s.path.length - 1])];
const length = (s: Stream) => s.dist[s.dist.length - 1];

describe('buildStreams', () => {
	it('walks a straight road once, in the direction driven, at its speed', () => {
		const streams = buildStreams(road(0, 0, 90, 900, [90, 50, 10]), OPTIONS);
		expect(streams).toHaveLength(1);
		const [[x0, y0], [x1, y1]] = ends(streams[0]);
		expect(x0).toBeLessThan(30);
		expect(x1).toBeGreaterThan(870);
		expect(Math.abs(y0)).toBeLessThan(1);
		expect(Math.abs(y1)).toBeLessThan(1);
		expect(new Set(streams[0].speeds)).toEqual(new Set([50]));
	});

	it('goes straight on at a crossing', () => {
		const east = road(0, 0, 90, 900, [90, 60, 20]);
		const north = road(450, -450, 0, 900, [0, 30, 5]);
		const streams = buildStreams([...east, ...north], OPTIONS);
		expect(streams).toHaveLength(2);
		for (const s of streams) {
			expect(length(s)).toBeGreaterThan(820);
			const xs = s.path.map((p) => metres(p)[0]);
			const ys = s.path.map((p) => metres(p)[1]);
			// One axis only: no turn into the other road.
			expect(
				Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
			).toBeLessThan(10);
		}
		expect(streams.map((s) => s.speeds[5]).sort()).toEqual([30, 60]);
	});

	it('follows a bend, without the corners of the cells', () => {
		const cells: FlowCell[] = [];
		const radius = 200;
		for (let a = 0; a <= 90; a += (SPACING / radius) * (180 / Math.PI)) {
			const r = (a * Math.PI) / 180;
			cells.push(cell(radius * Math.sin(r), radius * Math.cos(r), [90 + a, 40, 10]));
		}
		const streams = buildStreams(cells, OPTIONS);
		expect(streams).toHaveLength(1);
		expect(length(streams[0])).toBeGreaterThan(radius * 1.3);
		for (const p of streams[0].path) {
			const [x, y] = metres(p);
			expect(Math.abs(Math.hypot(x, y) - radius)).toBeLessThan(8);
		}
	});

	it('keeps two directions apart, each on the right, each with its speed', () => {
		const streams = buildStreams(road(0, 0, 90, 900, [90, 80, 10], [270, 20, 8]), OPTIONS);
		expect(streams).toHaveLength(2);
		const [fast, slow] = [...streams].sort((a, b) => b.speeds[3] - a.speeds[3]);
		expect(new Set(fast.speeds)).toEqual(new Set([80]));
		expect(new Set(slow.speeds)).toEqual(new Set([20]));
		// Eastbound runs south of the middle, westbound north of it.
		expect(metres(fast.path[20])[1]).toBeCloseTo(-5, 0);
		expect(metres(slow.path[20])[1]).toBeCloseTo(5, 0);
		expect(metres(fast.path[20])[0]).toBeGreaterThan(metres(fast.path[10])[0]);
		expect(metres(slow.path[20])[0]).toBeLessThan(metres(slow.path[10])[0]);
	});

	it('draws one line along a road whose cells scatter around it', () => {
		const cells: FlowCell[] = [];
		for (let x = 0; x <= 900; x += SPACING)
			for (const y of [-9, 9]) cells.push(cell(x + (y > 0 ? 9 : 0), y, [90, 50, 5]));
		const streams = buildStreams(cells, OPTIONS);
		expect(streams).toHaveLength(1);
		for (const p of streams[0].path.slice(3, -3)) expect(Math.abs(metres(p)[1])).toBeLessThan(6);
	});

	it('goes all the way round a small loop beside a fast road, not out onto it', () => {
		const loop: FlowCell[] = [];
		const radius = 40;
		// A full turn, its cells a step apart, driven at 30; the road passes 25 m beside it.
		for (let a = 0; a < 360; a += 22.5) {
			const r = (a * Math.PI) / 180;
			loop.push(cell(radius * Math.sin(r), radius * Math.cos(r), [(a + 90) % 360, 30, 6]));
		}
		const fast = road(-450, radius + 25, 90, 900, [90, 120, 80]);
		const streams = buildStreams([...loop, ...fast], OPTIONS);
		const round = streams.filter((s) => s.speeds[0] < 60);
		expect(round).toHaveLength(1);
		expect(new Set(round[0].speeds)).toEqual(new Set([30]));
		expect(length(round[0])).toBeGreaterThan(2 * Math.PI * radius * 0.8);
		expect(length(round[0])).toBeLessThan(2 * Math.PI * radius * 1.2);
		const quadrants = new Set(
			round[0].path.map(metres).map(([x, y]) => `${x > 0},${y > 0}`)
		);
		expect(quadrants.size).toBe(4);
		for (const s of streams.filter((s) => s.speeds[0] >= 60))
			for (const p of s.path) expect(Math.abs(metres(p)[1] - radius - 25)).toBeLessThan(2);
	});

	it('gives each way of a fork its line', () => {
		const cells = [
			...road(0, 0, 90, 450, [90, 60, 30]),
			...road(466, 9, 60, 450, [60, 60, 20]),
			...road(466, -9, 120, 450, [120, 60, 12])
		];
		const streams = buildStreams(cells, OPTIONS);
		const far = streams.map((s) => ends(s)[1]).filter(([x]) => x > 750);
		expect(far.map(([, y]) => Math.sign(y)).sort()).toEqual([-1, 1]);
	});

	it('ends at a dead end, and does not leap to the road beyond it', () => {
		const cells = [...road(0, 0, 90, 360, [90, 50, 10]), ...road(450, 0, 90, 360, [90, 50, 8])];
		const streams = buildStreams(cells, OPTIONS);
		expect(streams).toHaveLength(2);
		for (const s of streams) expect(length(s)).toBeLessThan(380);
	});

	it('keeps a road with one missing cell in one line', () => {
		const cells = road(0, 0, 90, 900, [90, 50, 10]).filter((_, i) => i !== 25);
		const streams = buildStreams(cells, OPTIONS);
		expect(streams).toHaveLength(1);
		expect(length(streams[0])).toBeGreaterThan(820);
	});

	it('draws a road driven twice, not one driven once', () => {
		expect(buildStreams(road(0, 0, 90, 900, [90, 30, 2]), OPTIONS)).toHaveLength(1);
		expect(buildStreams(road(0, 0, 90, 900, [90, 30, 1]), OPTIONS)).toEqual([]);
	});

	it('gives nothing for a lone patch of cells', () => {
		expect(buildStreams(road(0, 0, 90, 36, [90, 30, 50]), OPTIONS)).toEqual([]);
		expect(buildStreams([], OPTIONS)).toEqual([]);
	});

	it('draws a ring road once round', () => {
		const cells: FlowCell[] = [];
		for (let a = 0; a < 360; a += 10) {
			const r = (a * Math.PI) / 180;
			cells.push(cell(100 * Math.sin(r), 100 * Math.cos(r), [(a + 90) % 360, 30, 4]));
		}
		const streams = buildStreams(cells, OPTIONS);
		expect(streams).toHaveLength(1);
		expect(length(streams[0])).toBeLessThan(2 * Math.PI * 100 * 1.2);
	});

	it('holds the caps and keeps the busiest roads', () => {
		const cells = [0, 1, 2, 3, 4].flatMap((i) => road(0, i * 200, 90, 900, [90, 50, 3 + i * 10]));
		const two = buildStreams(cells, { ...OPTIONS, maxStreams: 2 });
		expect(two).toHaveLength(2);
		expect(two.map((s) => Math.round(metres(s.path[0])[1] / 200))).toEqual([4, 3]);
		const short = buildStreams(cells, { ...OPTIONS, maxPoints: 75 });
		expect(short.reduce((n, s) => n + s.path.length, 0)).toBeLessThanOrEqual(75);
	});
});

describe('packStreams', () => {
	const streams = buildStreams(
		[...road(0, 0, 90, 900, [90, 100, 40]), ...road(0, 300, 90, 900, [90, 10, 4])],
		OPTIONS
	);
	const tiers = packStreams(streams, 2);
	const lines = tiers.flatMap((t) =>
		Array.from({ length: t.length }, (_, i) => {
			const [a, b] = [t.startIndices[i], t.startIndices[i + 1]];
			return {
				periodS: t.periodS,
				seconds: (t.times[b - 1] - t.times[a]) * t.periodS,
				metres: (metres([t.positions[(b - 1) * 2], t.positions[(b - 1) * 2 + 1]])[0] -
					metres([t.positions[a * 2], 0])[0]) as number,
				points: b - a
			};
		})
	);

	it('times a particle by the speed: slow roads crawl', () => {
		expect(lines).toHaveLength(2);
		const pace = lines.map((l) => l.metres / l.seconds).sort((a, b) => a - b);
		// 0.9 px/s per km/h at 2 m per px.
		expect(pace[0]).toBeCloseTo(18, 0);
		expect(pace[1]).toBeCloseTo(180, -1);
	});

	it('sends particles more often where more was driven', () => {
		const [busy, quiet] = [...lines].sort((a, b) => a.seconds - b.seconds);
		expect(busy.periodS).toBeLessThan(quiet.periodS);
	});

	it('packs one colour and one time per point', () => {
		for (const t of tiers) {
			const n = t.startIndices[t.length];
			expect(t.positions).toHaveLength(n * 2);
			expect(t.colors).toHaveLength(n * 4);
			expect(t.times).toHaveLength(n);
		}
	});

	it('lifts the dark end of the scale so a crawl shows on the darkened map', () => {
		const luma = ([r, g, b]: number[]) => 0.3 * r + 0.55 * g + 0.15 * b;
		expect(luma(flowColor(3))).toBeGreaterThan(90);
		expect(flowColor(120)).toEqual(expect.arrayContaining([248]));
	});
});
