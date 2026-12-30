import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeMap } from './fakeMap';
import { FADE } from '$lib/utils/fade';

const protocols = vi.hoisted(() => new Map<string, unknown>());
vi.mock('maplibre-gl', () => ({
	addProtocol: (name: string, fn: unknown) => protocols.set(name, fn),
		removeProtocol: (name: string) => protocols.delete(name),
}));

import { HEAT_TUNING, mountHeat } from '$lib/utils/heatLayer';

const TIERS = [
	{ log2M: 3, distanceM: 8, minZoom: 14 },
	{ log2M: 5, distanceM: 32, minZoom: 10 },
	{ log2M: 7, distanceM: 128, minZoom: 0 }
];
const DEVICES = [{ serverId: 'main', deviceId: 1 }];
const FROM = new Date('2025-01-01T00:00:00Z');
const TO = new Date('2025-06-01T00:00:00Z');

let workers: { terminated: boolean }[] = [];
let fetches: { url: string; signal: AbortSignal }[] = [];

beforeEach(() => {
	protocols.clear();
	workers = [];
	fetches = [];
	vi.stubGlobal(
		'Worker',
		class {
			terminated = false;
			onmessage = null;
			onerror = null;
			constructor() {
				workers.push(this);
			}
			postMessage() {}
			terminate() {
				this.terminated = true;
			}
		}
	);
	// A block that never arrives, until it is aborted.
	vi.stubGlobal('fetch', (url: string, init: { signal: AbortSignal }) => {
		fetches.push({ url, signal: init.signal });
		return new Promise((_, reject) =>
			init.signal.addEventListener('abort', () =>
				reject(new DOMException('Aborted', 'AbortError'))
			)
		);
	});
});
afterEach(() => vi.unstubAllGlobals());

describe('mountHeat', () => {
	it('puts the protocol and workers on a loaded style; destroy removes all of it', async () => {
		const f = fakeMap(true);
		const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
		expect(f.layers.size).toBe(0);
		expect(protocols.has('trackheat')).toBe(true);
		expect(workers.length).toBeGreaterThan(0);

		heat.set(DEVICES, FROM, TO);
		expect([...f.layers.keys()]).toEqual(['trackheat']);
		const tiles = f.sources.get('trackheat')!.tiles;
		expect(tiles[0]).toMatch(/^trackheat:\/\/\{z\}\/\{x\}\/\{y\}\?r=\w+&p=1$/);

		// A tile asked for through the protocol fetches its blocks from /api/heat.
		const load = protocols.get('trackheat') as (
			p: { url: string },
			abort: AbortController
		) => Promise<unknown>;
		const at = (x: string) => ({
			url: tiles[0].replace('{z}', '12').replace('{x}', x).replace('{y}', '1436')
		});
		load(at('2140'), new AbortController()).catch(() => {});
		await new Promise((r) => setTimeout(r, 0));
		expect(fetches.length).toBeGreaterThan(0);
		expect(fetches.every((x) => x.url.startsWith('/api/heat?'))).toBe(true);

		// MapLibre frees a request slot only once the promise settles.
		const abort = new AbortController();
		const cancelled = load(at('2150'), abort);
		abort.abort();
		await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });

		heat.destroy();
		expect(f.layers.size).toBe(0);
		expect(f.sources.size).toBe(0);
		expect(protocols.size).toBe(0);
		expect(workers.every((w) => w.terminated)).toBe(true);
		expect(fetches.every((x) => x.signal.aborted)).toBe(true);
		expect(f.listeners()).toBe(0);
	});

	it('asks the server nothing for a tile cancelled under a wheel zoom', async () => {
		const f = fakeMap(true);
		// The wheel zoom is at 12 and heads for 9.
		Object.assign(f.map, { scrollZoom: { _targetZoom: 9 } });
		const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
		heat.set(DEVICES, FROM, TO);
		const load = protocols.get('trackheat') as Load;
		const abort = new AbortController();
		const asked = load({ url: tileOf(f.sources.get('trackheat')!.tiles[0], 2140) }, abort);
		await new Promise((r) => setTimeout(r, 0));
		abort.abort();
		await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
		await new Promise((r) => setTimeout(r, 0));
		expect(fetches).toEqual([]);
		heat.destroy();
	});

	const tileOf = (tiles: string, x: number) =>
		tiles.replace('{z}', '12').replace('{x}', String(x)).replace('{y}', '1436');
	type Load = (p: { url: string }, abort: AbortController) => Promise<{ data: unknown }>;

	it('fetches every preview asked for at once before any other block', async () => {
		const f = fakeMap(true);
		const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
		heat.set(DEVICES, FROM, TO);
		const load = protocols.get('trackheat') as Load;
		const tiles = f.sources.get('trackheat')!.tiles[0];
		const xs = [2140, 2141, 2142, 2143];
		for (const x of xs) load({ url: tileOf(tiles, x) }, new AbortController()).catch(() => {});
		await new Promise((r) => setTimeout(r, 0));
		const first = fetches.slice(0, xs.length).map((r) => new URL(r.url, 'http://x').searchParams);
		expect(first.map((q) => [Number(q.get('x0')) / 512, q.get('w')])).toEqual(
			xs.map((x) => [x, '512'])
		);
		heat.destroy();
	});

	it('asks for a failed tile again, twice, then lets it fail', async () => {
		vi.useFakeTimers();
		// jsdom draws no canvas; its Blob has no arrayBuffer either.
		vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
			done({ arrayBuffer: async () => new ArrayBuffer(3) } as Blob)
		);
		vi.stubGlobal('fetch', async () => new Response('refused', { status: 400 }));
		try {
			const f = fakeMap(true);
			const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
			heat.set(DEVICES, FROM, TO);
			const src = f.sources.get('trackheat')!;
			const reload = vi.spyOn(src, 'setTiles');
			const load = protocols.get('trackheat') as Load;
			const url = tileOf(src.tiles[0], 2140);
			const answer = () => load({ url }, new AbortController());
			for (let go = 1; go <= 2; go++) {
				// Empty, not an error: the map's reload skips errored tiles.
				await expect(answer()).resolves.toMatchObject({ data: expect.any(ArrayBuffer) });
				await vi.advanceTimersByTimeAsync(20_000);
				expect(reload).toHaveBeenCalledTimes(go);
			}
			await expect(answer()).rejects.toBeInstanceOf(Error);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(reload).toHaveBeenCalledTimes(2);
			heat.destroy();
		} finally {
			vi.useRealTimers();
			vi.restoreAllMocks();
		}
	});

	it('waits for the style, then applies the range and tuning set meanwhile', () => {
		const f = fakeMap(false);
		const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
		heat.set(DEVICES, FROM, TO);
		heat.tune({ ...HEAT_TUNING, dim: 0.5 });
		expect(f.layers.size).toBe(0);
		expect(protocols.size).toBe(0);
		f.fire('style.load');
		expect(f.layers.has('trackheat')).toBe(true);
		// A later style.load adds nothing more.
		f.fire('style.load');
		expect([...f.layers.keys()]).toEqual(['trackheat']);
		heat.tune({ ...HEAT_TUNING, dim: 0.3 });
		heat.destroy();
		expect(f.layers.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});

	it('no devices: the heat layer fades out, then goes; devices again before that take it back', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap(true);
			const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
			heat.set(DEVICES, FROM, TO);
			expect(f.layers.get('trackheat')).toMatchObject({
				'raster-fade-duration': 0,
				'raster-opacity': 1,
				'raster-opacity-transition': { duration: FADE.ms }
			});
			// A change while heat is shown waits 250 ms (one render per slider drag).
			heat.set([], FROM, TO);
			vi.advanceTimersByTime(300);
			expect(f.layers.get('trackheat')!['raster-opacity']).toBe(0);
			heat.set(DEVICES, FROM, TO);
			vi.advanceTimersByTime(300);
			expect(f.layers.get('trackheat')!['raster-opacity']).toBe(1);
			vi.advanceTimersByTime(FADE.ms);
			expect(f.layers.has('trackheat')).toBe(true);
			heat.set([], FROM, TO);
			vi.advanceTimersByTime(300);
			expect(f.layers.size).toBe(1);
			vi.advanceTimersByTime(FADE.ms);
			expect(f.layers.size).toBe(0);
			expect(f.sources.size).toBe(0);
			heat.destroy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('destroyed before the style loads, adds nothing', () => {
		const f = fakeMap(false);
		const heat = mountHeat(f.map, TIERS, HEAT_TUNING);
		heat.destroy();
		f.fire('style.load');
		expect(f.layers.size).toBe(0);
		expect(protocols.size).toBe(0);
		expect(workers.length).toBe(0);
		expect(f.listeners()).toBe(0);
	});
});
