import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine, type FromWorker, type ToWorker } from '$lib/utils/flow/engine';
import { FLOATS, SCALE } from '$lib/utils/flow/strokes';
import { inPolygon, type Polygon } from '$lib/utils/flow/view';

const Z = 13;
const N = 2 ** Z;
const [TX, TY] = [4280, 2870];
const lonOf = (x: number) => (x / N) * 360 - 180;
const latOf = (y: number) =>
	(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;

/** An invented road west to east through the middle of a tile. */
function cellsOf(x: number, y: number, cells = 150) {
	return Array.from({ length: cells }, (_, i) => [
		lonOf(x + (i + 0.5) / cells),
		latOf(y + 0.5),
		[[90, 50, 9, 1, 1]]
	]);
}

/** The requests made, each answered when the test says so. */
let requests: {
	url: string;
	x: number;
	signal: AbortSignal;
	answer(cells?: unknown[], status?: number): Promise<void>;
}[];
let posted: FromWorker[];

beforeEach(() => {
	requests = [];
	posted = [];
	vi.stubGlobal('fetch', (url: string, { signal }: { signal: AbortSignal }) => {
		const [, x, y] = url.match(/(\d+)\/(\d+)\?/)!.map(Number);
		return new Promise((resolve, reject) => {
			signal.addEventListener('abort', () => reject(new Error('aborted')));
			requests.push({
				url,
				x,
				signal,
				async answer(cells = cellsOf(x, y), status = 200) {
					resolve({ ok: status === 200, status, json: async () => cells });
					await new Promise((r) => setTimeout(r));
				}
			});
		});
	});
});
afterEach(() => vi.unstubAllGlobals());

/** A view `wide` tiles across, within one row, from tile TX + `from`. */
function view(from: number, wide: number, hour: number | null = null): ToWorker {
	const poly: Polygon = [
		[from + 0.05, 0.2],
		[from + wide - 0.05, 0.2],
		[from + wide - 0.05, 0.8],
		[from + 0.05, 0.8]
	].flatMap(([x, y]) => [(TX + x) / N, (TY + y) / N]);
	const mid: [number, number] = [(TX + from + wide / 2) / N, (TY + 0.5) / N];
	return { type: 'view', poly, mid, z: Z, metresPerPx: 5, hour };
}
const origin: [number, number] = [TX / N, TY / N];

function engine(first: ToWorker = view(0, 1), most = 500) {
	let seed = 5;
	const e = createEngine(
		(m) => posted.push(m),
		() => (seed = (seed * 48271) % 2147483647) / 2147483647
	);
	e.handle({ type: 'init', origin, most });
	e.handle(first);
	return e;
}
const status = () => posted.filter((m) => m.type === 'state').at(-1)?.status;
/** The steps up to `until`, as rows of the strokes' layout. */
function steps(e: ReturnType<typeof engine>, now: number, until: number) {
	posted = posted.filter((m) => m.type !== 'steps');
	e.handle({ type: 'until', now, until });
	const last = posted.find((m) => m.type === 'steps');
	if (!last) return [];
	return Array.from({ length: last.steps.length / FLOATS }, (_, i) =>
		Array.from(last.steps.subarray(i * FLOATS, (i + 1) * FLOATS))
	);
}
/** One step of every particle: how many there are, but for one now and then at a road's end. */
const all = (e: ReturnType<typeof engine>, at: number) => steps(e, at, at);
/** Answers what is asked for and still open, this many cells a tile. */
async function answer(cells: number, from = 0) {
	for (const r of requests.slice(from)) {
		const y = Number(r.url.match(/(\d+)\?/)![1]);
		await r.answer(cellsOf(r.x, y, cells));
	}
}
const request = (dx: number, hour: number | null = null) =>
	requests.find(
		(r) => r.url === `/api/h3-flow/${Z}/${TX + dx}/${TY}?v=3${hour === null ? '' : `&hour=${hour}`}`
	)!;
/** The tile a step begins in, from TX. */
const tileOf = (step: number[]) => Math.floor((step[0] / SCALE + origin[0]) * N) - TX;

describe('the flow engine', () => {
	it('asks for the view from the middle outwards, six at a time, the ring after it', async () => {
		engine(view(0, 3));
		expect(requests.map((r) => r.x - TX)).toEqual([1, 0, 2]);
		for (const r of requests.slice(0, 2)) await r.answer();
		expect(requests).toHaveLength(3);
		await requests[2].answer();
		expect(requests).toHaveLength(9);
		expect(new Set(requests.map((r) => r.url)).size).toBe(9);
	});

	it('walks on a tile as soon as it is there, and gives a later one its share', async () => {
		const e = engine(view(0, 2));
		expect(status()).toBe('loading');
		await requests[0].answer();
		expect(status()).toBe('ready');
		const early = steps(e, 0, 1);
		expect(early.length).toBeGreaterThan(30);
		const first = tileOf(early[0]);
		expect(early.every((s) => tileOf(s) === first)).toBe(true);
		await requests[1].answer();
		const later = steps(e, 1, 1.25);
		const there = later.filter((s) => tileOf(s) !== first).length;
		expect(there).toBeGreaterThan(later.length / 4);
		expect(there).toBeLessThan((later.length * 3) / 4);
	});

	it('leaves a gap and no burst after a late call', async () => {
		const e = engine();
		await requests[0].answer();
		steps(e, 0, 1);
		const some = steps(e, 1, 1.25).length;
		const after = steps(e, 60, 60.25);
		expect(after.length).toBeLessThan(some * 2);
		expect(Math.min(...after.map((s) => s[4]))).toBeGreaterThanOrEqual(60);
	});

	it('keeps particles in the polygon and aborts what the view no longer wants', async () => {
		const e = engine(view(0, 2));
		await requests[0].answer();
		await requests[1].answer();
		e.handle(view(10, 2));
		const old = requests.filter((r) => Math.abs(r.x - TX) < 5);
		expect(old.slice(2).every((r) => r.signal.aborted)).toBe(true);
		expect(steps(e, 0, 0.25)).toEqual([]);
		expect(status()).toBe('loading');
		for (const r of requests.filter((r) => !r.signal.aborted && r.x - TX > 9)) await r.answer();
		const poly = (view(10, 2) as { poly: Polygon }).poly;
		const next = steps(e, 1, 1.25);
		expect(next.length).toBeGreaterThan(30);
		expect(next.every((s) => inPolygon(poly, s[0] / SCALE + origin[0], s[1] / SCALE + origin[1])))
			.toBe(true);
		// The tiles of the first view are still there.
		const before = requests.length;
		const had = requests.slice(0, 2).map((r) => r.url);
		e.handle(view(0, 2));
		expect(steps(e, 2, 2.25).length).toBeGreaterThan(30);
		expect(requests.slice(before).filter((r) => had.includes(r.url))).toEqual([]);
	});

	it('walks on in the hour before until the new one has its tiles', async () => {
		const e = engine(view(0, 1, null));
		await requests[0].answer();
		const asked = requests.length;
		e.handle(view(0, 1, 7));
		expect(status()).toBe('ready');
		expect(steps(e, 0, 0.25).length).toBeGreaterThan(30);
		const next = requests.slice(asked).find((r) => r.x === TX)!;
		expect(next.url).toMatch(/&hour=7$/);
		await next.answer([]);
		expect(status()).toBe('empty');
		expect(posted.at(-1)).toMatchObject({ settled: true });
	});

	it('says failed where no tile of the view could be had, empty where they hold nothing', async () => {
		engine();
		await requests[0].answer([], 500);
		expect(status()).toBe('failed');
		posted = [];
		engine();
		await requests.at(-1)!.answer([]);
		expect(status()).toBe('empty');
	});

	it('keeps the swarm while tiles are missing and lets it down by those that end', async () => {
		const e = engine(view(0, 2));
		await request(0).answer(cellsOf(TX, TY, 8000));
		await request(1).answer(cellsOf(TX + 1, TY, 8000));
		const many = all(e, 1).length;
		expect(many).toBeGreaterThan(120);
		// One tile of the next view is there, the other not: half the starts.
		e.handle(view(1, 2));
		expect(all(e, 2).length).toBeGreaterThan(many * 0.95);
		await request(2).answer(cellsOf(TX + 2, TY, 150));
		expect(all(e, 3).length).toBeGreaterThan(many * 0.9);
		for (let t = 4; t < 40; t += 0.5) steps(e, t, t + 0.5);
		expect(all(e, 41).length).toBeLessThan(many * 0.65);
		expect(all(e, 42).length).toBeGreaterThan(many * 0.4);
	});

	it('gives new ground its share at once where the tile is already kept', async () => {
		const e = engine(view(0, 1), 100);
		await request(0).answer(cellsOf(TX, TY, 12000));
		await request(1).answer(cellsOf(TX + 1, TY, 12000));
		expect(all(e, 1).filter((s) => tileOf(s) === 1)).toHaveLength(0);
		e.handle(view(0, 2));
		const there = all(e, 2).filter((s) => tileOf(s) === 1).length;
		expect(there).toBeGreaterThan(30);
		expect(there).toBeLessThan(70);
	});

	it('gives new ground its share when the tiles of another hour are there', async () => {
		const e = engine(view(0, 1), 100);
		await request(0).answer(cellsOf(TX, TY, 12000));
		e.handle(view(0, 2, 7));
		await answer(12000, 1);
		expect(request(1, 7)).toBeDefined();
		const there = all(e, 1).filter((s) => tileOf(s) === 1).length;
		expect(there).toBeGreaterThan(30);
		expect(there).toBeLessThan(70);
	});

	it('moves nobody who is still seen on zooming in', async () => {
		const e = engine(view(0, 2), 100);
		await request(0).answer(cellsOf(TX, TY, 12000));
		await request(1).answer(cellsOf(TX + 1, TY, 12000));
		const next = view(0, 1) as Extract<ToWorker, { type: 'view' }>;
		const seen = steps(e, 1, 1).filter((s) =>
			inPolygon(next.poly, s[2] / SCALE + origin[0], s[3] / SCALE + origin[1])
		);
		expect(seen.length).toBeGreaterThan(30);
		e.handle(next);
		const starts = new Set(all(e, 2).map((s) => `${s[0]} ${s[1]}`));
		expect(seen.filter((s) => !starts.has(`${s[2]} ${s[3]}`))).toEqual([]);
	});

	it.each([
		[13, 11000],
		[11, 3800]
	])('has one particle to as many starts as the cells of zoom %i ask', async (z, cells) => {
		const [x, y] = [TX >> (13 - z), TY >> (13 - z)];
		const n = 2 ** z;
		const poly = [
			[x, y + 0.2],
			[x + 1, y + 0.2],
			[x + 1, y + 0.8],
			[x, y + 0.8]
		].flatMap(([px, py]) => [px / n, py / n]);
		const e = engine({
			type: 'view',
			poly,
			mid: [(x + 0.5) / n, (y + 0.5) / n],
			z,
			metresPerPx: 5,
			hour: null
		});
		const road = Array.from({ length: cells }, (_, i) => {
			const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n)));
			return [((x + (i + 0.5) / cells) / n) * 360 - 180, (lat * 180) / Math.PI, [[90, 50, 9, 1, 1]]];
		});
		await requests[0].answer(road);
		// 100 by either figure.
		const many = all(e, 1).length;
		expect(many).toBeGreaterThan(90);
		expect(many).toBeLessThanOrEqual(100);
	});

	it('draws nothing across a gap in the road', async () => {
		const e = engine();
		// Both ends of a road of 3.3 km, the 1.3 km between them never recorded.
		const road = cellsOf(TX, TY, 600).filter((_, i) => i < 180 || i >= 420);
		await requests[0].answer(road);
		let first = 0;
		let second = 0;
		for (let t = 0; t < 30; t += 0.5)
			for (const s of steps(e, t, t + 0.5)) {
				const [a, b] = [s[0], s[2]].map((x) => (x / SCALE + origin[0]) * N - TX);
				expect(b - a).toBeLessThan(0.05);
				expect(b > 0.32 && a < 0.68).toBe(false);
				if (b < 0.32) first++;
				else second++;
			}
		expect(first).toBeGreaterThan(100);
		expect(second).toBeGreaterThan(100);
	});

	it('lets go of everything when the flow is off', async () => {
		const e = engine(view(0, 3));
		await requests[0].answer();
		e.handle({ type: 'off' });
		expect(requests.slice(1).every((r) => r.signal.aborted)).toBe(true);
		posted = [];
		e.handle({ type: 'until', now: 0, until: 1 });
		expect(posted).toEqual([]);
	});
});
