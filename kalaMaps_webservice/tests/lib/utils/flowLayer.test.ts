import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flowTileUrls, flowTileZoom, mountFlow, type FlowState } from '$lib/utils/flow/flowLayer';
import { Field, type Particle } from '$lib/utils/flow/swarm';

const m = vi.hoisted(() => ({
	add: vi.fn(),
	at: vi.fn(),
	clear: vi.fn(),
	destroy: vi.fn(),
	mount: vi.fn()
}));
vi.mock('$lib/utils/flow/strokes', () => ({
	TRAIL_S: 1.5,
	mountStrokes: (...args: unknown[]) => {
		m.mount(...args);
		return { add: m.add, at: m.at, clear: m.clear, destroy: m.destroy };
	}
}));

/** A road along the middle of the view. */
const CELLS = Array.from({ length: 60 }, (_, i) => [8 + i * 0.0002, 47, [[90, 50, 9, 1, 1]]]);

let urls: string[] = [];
let zoom = 13;
let lon = 8.006;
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
		}
	};
	return query;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	urls = [];
	zoom = 13;
	lon = 8.006;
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
		getCenter: () => ({ lng: lon, lat: 47 }),
		getBounds: () => ({
			getWest: () => lon - 0.01,
			getEast: () => lon + 0.01,
			getSouth: () => 46.99,
			getNorth: () => 47.01
		}),
		triggerRepaint: vi.fn()
	};
	const states: FlowState[] = [];
	const flow = mountFlow(map as never, (s) => states.push(s));
	const move = async () => {
		handlers.moveend?.();
		await vi.advanceTimersByTimeAsync(300);
	};
	return { flow, map, move, handlers, state: () => states.at(-1) };
}
const settle = () => vi.advanceTimersByTimeAsync(50);
function hide(to: boolean) {
	hidden = to;
	document.dispatchEvent(new Event('visibilitychange'));
}

describe('flow tiles', () => {
	it('come at zoom 13 for every street zoom, at the map zoom below', () => {
		expect([10.4, 11.9, 12.99, 13, 17].map(flowTileZoom)).toEqual([10, 11, 12, 13, 13]);
	});

	it('cover the box, with the shape version and the hour in the query', () => {
		const box = { west: 8, south: 47, east: 8.001, north: 47.001 };
		const urls = flowTileUrls(box, 13, 7);
		expect(urls).toHaveLength(1);
		expect(urls[0]).toMatch(/^\/api\/h3-flow\/13\/\d+\/\d+\?v=2&hour=7$/);
		expect(flowTileUrls(box, 13, null)[0]).toMatch(/^\/api\/h3-flow\/13\/\d+\/\d+\?v=2$/);
	});
});

describe('mountFlow', () => {
	it('draws the steps of its particles, and a picture is a repaint', async () => {
		const { flow, map, state } = mount();
		await settle();
		expect(state()?.status).toBe('ready');
		await vi.advanceTimersByTimeAsync(1000);
		expect(m.add).toHaveBeenCalled();
		expect(m.at.mock.lastCall![0]).toBeGreaterThan(0.7);
		expect(map.triggerRepaint).toHaveBeenCalled();
		expect(m.mount).toHaveBeenCalledOnce();
		flow.destroy();
	});

	it('stops while the page is hidden and goes on without a jump', async () => {
		const { flow, map } = mount();
		await vi.advanceTimersByTimeAsync(500);
		hide(true);
		const before = m.at.mock.lastCall![0];
		map.triggerRepaint.mockClear();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		hide(false);
		await vi.advanceTimersByTimeAsync(100);
		expect(m.at.mock.lastCall![0] - before).toBeLessThan(0.2);
		flow.destroy();
	});

	it('keeps its particles over a new view and a new hour, which asks for new tiles', async () => {
		// No walking: a particle that starts does so because the field changed.
		hidden = true;
		const started = vi.spyOn(Field.prototype, 'start');
		const carried = vi.spyOn(Field.prototype, 'metres');
		const { flow, move } = mount();
		await settle();
		expect(started).toHaveBeenCalledTimes(30);
		lon = 8.007;
		await move();
		expect(carried).not.toHaveBeenCalled();
		lon = 8.014;
		await move();
		expect(carried).toHaveBeenCalledTimes(30);
		urls = [];
		flow.setHour(7);
		await vi.advanceTimersByTimeAsync(300);
		expect(urls.length).toBeGreaterThan(0);
		expect(urls.every((u) => u.endsWith('&hour=7'))).toBe(true);
		expect(carried).toHaveBeenCalledTimes(60);
		expect(started).toHaveBeenCalledTimes(30);
		flow.destroy();
	});

	it('starts its first particles at ages up to half a life, so that they end apart', async () => {
		hidden = true;
		const started = vi.spyOn(Field.prototype, 'start');
		const { flow } = mount();
		await settle();
		const ages = started.mock.results.map((r) => (r.value as Particle).age);
		expect(Math.max(...ages)).toBeLessThanOrEqual(300);
		expect(Math.max(...ages) - Math.min(...ages)).toBeGreaterThan(150);
		flow.destroy();
	});

	it('stands as one moment under reduced motion, after each new field, with no frames', async () => {
		motion.matches = true;
		const frames = vi.spyOn(window, 'requestAnimationFrame');
		const { flow, move, state } = mount();
		await settle();
		expect(state()?.status).toBe('ready');
		expect(m.add).toHaveBeenCalled();
		m.add.mockClear();
		lon = 8.018;
		await move();
		expect(m.add).toHaveBeenCalled();
		expect(frames).not.toHaveBeenCalled();
		flow.destroy();
	});

	it('leaves nothing behind when destroyed', async () => {
		const { flow, map, handlers } = mount();
		await settle();
		flow.destroy();
		expect(m.destroy).toHaveBeenCalledOnce();
		expect(handlers).toEqual({});
		map.triggerRepaint.mockClear();
		m.add.mockClear();
		motion.change(false);
		hide(false);
		await vi.advanceTimersByTimeAsync(500);
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		expect(m.add).not.toHaveBeenCalled();
	});

	it('asks for the hour chosen at street zooms only', async () => {
		const { flow, move, state } = mount();
		flow.setHour(7);
		await settle();
		expect(urls.every((u) => u.endsWith('&hour=7'))).toBe(true);
		expect(state()?.allHours).toBe(false);
		urls = [];
		zoom = 11;
		await move();
		expect(urls.length).toBeGreaterThan(0);
		expect(urls.every((u) => u.startsWith('/api/h3-flow/11/') && !u.includes('hour'))).toBe(true);
		expect(state()?.allHours).toBe(true);
		flow.destroy();
	});

	it('takes the strokes away below the lowest zoom with directions', async () => {
		const { flow, move, state } = mount();
		await settle();
		urls = [];
		zoom = 9;
		await move();
		expect(state()?.status).toBe('zoom');
		expect(m.clear).toHaveBeenCalled();
		expect(urls).toEqual([]);
		flow.destroy();
	});

	it('says that it failed where the strokes cannot be drawn, and asks for no frame', async () => {
		m.mount.mockImplementationOnce((...args: unknown[]) => (args[4] as () => void)());
		const frames = vi.spyOn(window, 'requestAnimationFrame');
		const { flow, state } = mount();
		await settle();
		expect(state()?.status).toBe('failed');
		expect(frames).not.toHaveBeenCalled();
		flow.destroy();
	});
});

describe('mountFlow under way', () => {
	it('takes an hour chosen while the first build is still loading', async () => {
		const { flow } = mount();
		await vi.advanceTimersByTimeAsync(0);
		flow.setHour(9);
		await vi.advanceTimersByTimeAsync(300);
		expect(urls.at(-1)).toMatch(/&hour=9$/);
		flow.destroy();
	});

	it('rebuilds while a camera ends a move every frame', async () => {
		const { flow, handlers } = mount();
		await settle();
		const carried = vi.spyOn(Field.prototype, 'metres');
		lon = 8.014;
		for (let i = 0; i < 30; i++) {
			handlers.moveend();
			await vi.advanceTimersByTimeAsync(16);
		}
		expect(carried).toHaveBeenCalled();
		flow.destroy();
	});
});

describe('mountStrokes', () => {
	/** A map that hands the layer this drawing context as it is added. */
	async function added(context: object) {
		const { mountStrokes } = await vi.importActual<typeof import('$lib/utils/flow/strokes')>(
			'$lib/utils/flow/strokes'
		);
		let layer: { render(gl: unknown, matrix: number[]): void };
		const map = {
			addLayer: (l: never) => {
				layer = l;
				(l as { onAdd(map: unknown, gl: object): void }).onAdd(map, context);
			},
			getLayer: () => undefined,
			removeLayer: vi.fn(),
			getCanvas: vi.fn(),
			triggerRepaint: vi.fn()
		};
		const onfail = vi.fn();
		const strokes = mountStrokes(map as never, 's', [0, 0], { width: 2 }, onfail);
		strokes.add(0, 0, 1, 1, 0, 1, [1, 2, 3]);
		layer!.render(context, []);
		return { onfail, map };
	}

	it('stays empty without WebGL2 and says so, and draws while it fades', async () => {
		const { onfail, map } = await added({});
		expect(onfail).toHaveBeenCalledOnce();
		expect(map.triggerRepaint).toHaveBeenCalled();
	});

	it('does the same where the shader does not build', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const nothing = () => ({});
		const { onfail } = await added({
			createVertexArray: nothing,
			createProgram: nothing,
			createShader: nothing,
			shaderSource: nothing,
			compileShader: nothing,
			attachShader: nothing,
			linkProgram: nothing,
			deleteProgram: nothing,
			getProgramParameter: () => false,
			getProgramInfoLog: nothing,
			getShaderInfoLog: nothing
		});
		expect(onfail).toHaveBeenCalledOnce();
	});
});
