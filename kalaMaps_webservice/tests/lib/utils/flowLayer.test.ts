import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flowTileUrls, flowTileZoom, mountFlow, type FlowState } from '$lib/utils/flow/flowLayer';
import { buildStreams, packStreams } from '$lib/utils/flow/streams';
import type { FlowJob } from '$lib/utils/flow/flow.worker';

type Cfg = { id: string; type: string; clock?: { seconds(): number } };

/** A road along the middle of the view. */
const CELLS = Array.from({ length: 60 }, (_, i) => [8 + i * 0.0002, 47, [[90, 50, 9]]]);

let urls: string[] = [];
let zoom = 13;
let lon = 8;
let hidden = false;
/** The reader's reduced-motion setting, and who listens to it. */
let motion: { matches: boolean; change(to: boolean): void };

function motionSetting() {
	const listeners = new Set<() => void>();
	const query = {
		matches: false,
		addEventListener: (_: string, fn: () => void) => listeners.add(fn),
		removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
		change(to: boolean) {
			query.matches = to;
			listeners.forEach((fn) => fn());
		},
		listeners
	};
	return query;
}

beforeEach(() => {
	vi.useFakeTimers();
	urls = [];
	zoom = 13;
	lon = 8;
	hidden = false;
	const reduced = motionSetting();
	motion = reduced;
	vi.stubGlobal('matchMedia', (q: string) => (q.includes('motion') ? reduced : { matches: false }));
	vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
	vi.stubGlobal('fetch', async (url: string) => {
		urls.push(url);
		return { ok: true, json: async () => CELLS };
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function mount() {
	const handlers: Record<string, () => void> = {};
	const map = {
		on: (ev: string, fn: () => void) => (handlers[ev] = fn),
		off: (ev: string) => delete handlers[ev],
		getZoom: () => zoom,
		getBounds: () => ({
			getWest: () => lon - 0.01,
			getEast: () => lon + 0.01,
			getSouth: () => 46.99,
			getNorth: () => 47.01
		}),
		triggerRepaint: vi.fn()
	};
	let layers: Cfg[] = [];
	const states: FlowState[] = [];
	const worker = () => {
		const w = {
			onmessage: (_: unknown) => {},
			postMessage: (job: FlowJob) =>
				queueMicrotask(() =>
					w.onmessage({
						data: { id: job.id, tiers: packStreams(buildStreams(job.cells, job.walk), job.mPerPx) }
					})
				),
			terminate: () => {}
		};
		return w as unknown as Worker;
	};
	const flow = mountFlow(
		map as never,
		(l) => (layers = l as Cfg[]),
		(s) => states.push(s),
		worker
	);
	const move = async () => {
		handlers.moveend?.();
		await vi.advanceTimersByTimeAsync(300);
	};
	return { flow, map, move, handlers, layers: () => layers, state: () => states.at(-1) };
}
const settle = () => vi.advanceTimersByTimeAsync(50);

describe('flow tiles', () => {
	it('come at zoom 13 for every street zoom, at the map zoom below', () => {
		expect([10.4, 11.9, 12.99, 13, 17].map(flowTileZoom)).toEqual([10, 11, 12, 13, 13]);
	});

	it('cover the box, with the hour in the query', () => {
		const urls = flowTileUrls({ west: 8, south: 47, east: 8.001, north: 47.001 }, 13, 7);
		expect(urls).toHaveLength(1);
		expect(urls[0]).toMatch(/^\/api\/h3-flow\/13\/\d+\/\d+\?hour=7$/);
	});
});

describe('mountFlow', () => {
	it('draws the roads and their particles, and moves them by repainting only', async () => {
		const { flow, map, layers, state } = mount();
		await settle();
		expect(state()?.status).toBe('ready');
		expect(layers().map((l) => l.type)).toContain('TripsLayer');
		expect(layers().map((l) => l.type)).toContain('PathLayer');
		const built = layers();
		const clock = built.find((l) => l.clock)!.clock!;
		const t0 = clock.seconds();
		await vi.advanceTimersByTimeAsync(1000);
		expect(clock.seconds() - t0).toBeGreaterThan(0.7);
		expect(map.triggerRepaint).toHaveBeenCalled();
		expect(layers()).toBe(built);
		flow.destroy();
	});

	it('stands still while motion is reduced or the page hidden, and after destroy', async () => {
		const { flow, map, layers, handlers } = mount();
		await settle();
		const clock = layers().find((l) => l.clock)!.clock!;
		const still = async () => {
			map.triggerRepaint.mockClear();
			const t = clock.seconds();
			await vi.advanceTimersByTimeAsync(500);
			expect(clock.seconds()).toBe(t);
			expect(map.triggerRepaint).not.toHaveBeenCalled();
		};
		motion.change(true);
		await still();
		motion.change(false);
		hidden = true;
		document.dispatchEvent(new Event('visibilitychange'));
		await still();
		hidden = false;
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(100);
		expect(map.triggerRepaint).toHaveBeenCalled();
		flow.destroy();
		await still();
		expect(handlers).toEqual({});
	});

	it('asks for no frame from the start where motion is reduced', async () => {
		motion.matches = true;
		const frames = vi.spyOn(window, 'requestAnimationFrame');
		const { flow, map, layers, state } = mount();
		await settle();
		await vi.advanceTimersByTimeAsync(500);
		expect(state()?.status).toBe('ready');
		expect(layers().map((l) => l.type)).toContain('TripsLayer');
		expect(frames).not.toHaveBeenCalled();
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		flow.destroy();
	});

	it('keeps the streams over a small pan and builds anew, under new ids, when the view leaves them', async () => {
		const { flow, move, layers } = mount();
		await settle();
		const first = layers().map((l) => l.id);
		const asked = urls.length;
		lon = 8.001;
		await move();
		expect(layers().map((l) => l.id)).toEqual(first);
		expect(urls.length).toBe(asked);
		lon = 8.01;
		await move();
		expect(layers()[0].id).not.toBe(first[0]);
		flow.destroy();
	});

	it('asks for the hour chosen at street zooms only', async () => {
		const { flow, move, state } = mount();
		flow.setHour(7);
		await settle();
		expect(urls.every((u) => u.endsWith('?hour=7'))).toBe(true);
		expect(state()?.allHours).toBe(false);
		urls = [];
		zoom = 11;
		await move();
		expect(urls.length).toBeGreaterThan(0);
		expect(urls.every((u) => u.startsWith('/api/h3-flow/11/') && !u.includes('hour'))).toBe(true);
		expect(state()?.allHours).toBe(true);
		flow.destroy();
	});

	it('says to zoom in below the lowest zoom with directions, and asks for nothing', async () => {
		zoom = 9;
		const { flow, layers, state } = mount();
		await settle();
		expect(state()?.status).toBe('zoom');
		expect(layers()).toEqual([]);
		expect(urls).toEqual([]);
		flow.destroy();
	});
});

describe('mountFlow under way', () => {
	it('takes an hour chosen while the first build is still loading', async () => {
		const { flow } = mount();
		await vi.advanceTimersByTimeAsync(0);
		flow.setHour(9);
		await vi.advanceTimersByTimeAsync(300);
		expect(urls.at(-1)).toMatch(/\?hour=9$/);
		flow.destroy();
	});

	it('rebuilds while a camera ends a move every frame', async () => {
		const { flow, handlers, layers } = mount();
		await settle();
		const first = layers()[0].id;
		lon = 8.01;
		for (let i = 0; i < 30; i++) {
			handlers.moveend();
			await vi.advanceTimersByTimeAsync(16);
		}
		expect(layers()[0].id).not.toBe(first);
		flow.destroy();
	});
});
