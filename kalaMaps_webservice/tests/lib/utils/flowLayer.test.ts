import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountFlow, type FlowState } from '$lib/utils/flow/flowLayer';
import type { FromWorker, ToWorker } from '$lib/utils/flow/engine';

const m = vi.hoisted(() => ({
	addAll: vi.fn(),
	at: vi.fn(),
	clear: vi.fn(),
	destroy: vi.fn(),
	mount: vi.fn()
}));
vi.mock('$lib/utils/flow/strokes', () => ({
	TRAIL_S: 1.5,
	mountStrokes: (...args: unknown[]) => {
		m.mount(...args);
		return { addAll: m.addAll, at: m.at, clear: m.clear, destroy: m.destroy };
	}
}));

/** The worker as the layer sees it: what it was told, and what it answers. */
class FakeWorker {
	static last: FakeWorker;
	told: ToWorker[] = [];
	terminate = vi.fn();
	onmessage: ((e: { data: FromWorker }) => void) | null = null;
	onerror: ((e: { message: string }) => void) | null = null;
	constructor() {
		FakeWorker.last = this;
	}
	postMessage(message: ToWorker) {
		this.told.push(message);
	}
	say(data: FromWorker) {
		this.onmessage!({ data });
	}
	ready() {
		this.say({ type: 'state', status: 'ready', settled: true });
	}
	of<K extends ToWorker['type']>(type: K) {
		return this.told.filter((t): t is Extract<ToWorker, { type: K }> => t.type === type);
	}
}

let zoom = 13;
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
	zoom = 13;
	hidden = false;
	const reduced = motionSetting();
	motion = reduced;
	vi.stubGlobal('matchMedia', (q: string) => (q.includes('motion') ? reduced : { matches: false }));
	vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
	vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function mount() {
	const handlers: Record<string, () => void> = {};
	const map = {
		on: (ev: string, fn: () => void) => (handlers[ev] = fn),
		off: (ev: string) => delete handlers[ev],
		getZoom: () => zoom,
		getCenter: () => ({ lng: 8, lat: 47 }),
		getCanvas: () => ({ clientWidth: 1000, clientHeight: 800 }),
		unproject: ([x, y]: [number, number]) => ({ lng: 8 + x / 1e5, lat: 47 - y / 1e5 }),
		project: (p: { lat: number }) => ({ x: 0, y: (47 - p.lat) * 1e5 }),
		triggerRepaint: vi.fn()
	};
	const states: FlowState[] = [];
	const flow = mountFlow(map as never, (s) => states.push(s));
	await vi.advanceTimersByTimeAsync(0);
	const move = async () => {
		handlers.moveend?.();
		await vi.advanceTimersByTimeAsync(300);
	};
	return { flow, map, move, handlers, worker: FakeWorker.last, state: () => states.at(-1) };
}
const step = () => new Float32Array([0, 0, 1, 1, 0, 1, 1, 1, 1]);
function hide(to: boolean) {
	hidden = to;
	document.dispatchEvent(new Event('visibilitychange'));
}

describe('mountFlow', () => {
	it('tells the worker the view, asks for steps ahead of its clock and draws them', async () => {
		const { flow, map, worker, state } = await mount();
		expect(worker.told.map((t) => t.type)).toEqual(['init', 'view']);
		expect(worker.of('view')[0]).toMatchObject({ z: 13, hour: null });
		expect(worker.of('view')[0].poly).toHaveLength(8);
		expect(state()?.status).toBe('loading');
		worker.ready();
		expect(state()?.status).toBe('ready');
		await vi.advanceTimersByTimeAsync(1000);
		const asked = worker.of('until');
		expect(asked.length).toBeGreaterThan(6);
		expect(asked.length).toBeLessThan(12);
		expect(asked.at(-1)!.until - asked.at(-1)!.now).toBeCloseTo(0.25);
		worker.say({ type: 'steps', steps: step() });
		expect(m.addAll).toHaveBeenCalledOnce();
		expect(m.at.mock.lastCall![0]).toBeGreaterThan(0.7);
		expect(map.triggerRepaint).toHaveBeenCalled();
		expect(m.mount).toHaveBeenCalledOnce();
		flow.destroy();
	});

	it('asks for nothing while the page is hidden and goes on without a jump', async () => {
		const { flow, worker } = await mount();
		worker.ready();
		await vi.advanceTimersByTimeAsync(500);
		const before = worker.of('until').at(-1)!.now;
		hide(true);
		const count = worker.of('until').length;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(worker.of('until')).toHaveLength(count);
		hide(false);
		await vi.advanceTimersByTimeAsync(100);
		expect(worker.of('until').at(-1)!.now - before).toBeLessThan(0.3);
		flow.destroy();
	});

	it('looks at the view while it moves and after it, without one look for every move', async () => {
		const { flow, handlers, worker } = await mount();
		for (let i = 0; i < 60; i++) {
			handlers.move();
			await vi.advanceTimersByTimeAsync(16);
		}
		// About one each quarter second of a second's drag.
		expect(worker.of('view').length).toBeGreaterThanOrEqual(4);
		expect(worker.of('view').length).toBeLessThanOrEqual(5);
		flow.destroy();
	});

	it('gives the hour chosen, and says that zoomed out there is none', async () => {
		const { flow, move, worker, state } = await mount();
		flow.setHour(7);
		await vi.advanceTimersByTimeAsync(300);
		expect(worker.of('view').at(-1)!.hour).toBe(7);
		expect(state()?.allHours).toBe(false);
		zoom = 11;
		await move();
		expect(worker.of('view').at(-1)!.z).toBe(11);
		expect(state()?.allHours).toBe(true);
		flow.destroy();
	});

	it('takes the strokes away below the lowest zoom with directions', async () => {
		const { flow, move, worker, state } = await mount();
		worker.ready();
		zoom = 9;
		await move();
		expect(state()?.status).toBe('zoom');
		expect(worker.told.at(-1)).toEqual({ type: 'off' });
		expect(m.clear).toHaveBeenCalled();
		// An answer still under way changes nothing.
		worker.say({ type: 'steps', steps: step() });
		worker.ready();
		expect(m.addAll).not.toHaveBeenCalled();
		expect(state()?.status).toBe('zoom');
		flow.destroy();
	});

	it('stands as one moment under reduced motion, with no frames', async () => {
		motion.matches = true;
		const frames = vi.spyOn(window, 'requestAnimationFrame');
		const { flow, worker } = await mount();
		worker.ready();
		const still = worker.of('until').at(-1)!;
		expect(still).toMatchObject({ still: true, now: 0, until: 1.5 });
		worker.say({ type: 'steps', steps: step(), still: 1.5 });
		expect(m.clear).toHaveBeenCalled();
		expect(m.addAll).toHaveBeenCalledOnce();
		expect(m.at).toHaveBeenLastCalledWith(1.5);
		expect(frames).not.toHaveBeenCalled();
		flow.destroy();
	});

	it('says that it failed where the worker dies', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { flow, worker, state } = await mount();
		worker.onerror!({ message: 'gone' });
		expect(state()?.status).toBe('failed');
		expect(worker.terminate).toHaveBeenCalled();
		flow.destroy();
	});

	it('says that it failed where the strokes cannot be drawn, and asks for no frame', async () => {
		m.mount.mockImplementationOnce((...args: unknown[]) => (args[4] as () => void)());
		const frames = vi.spyOn(window, 'requestAnimationFrame');
		const { flow, worker, state } = await mount();
		worker.ready();
		expect(state()?.status).toBe('failed');
		expect(frames).not.toHaveBeenCalled();
		flow.destroy();
	});

	it('leaves nothing behind when destroyed', async () => {
		const { flow, map, worker, handlers } = await mount();
		worker.ready();
		flow.destroy();
		expect(m.destroy).toHaveBeenCalledOnce();
		expect(worker.terminate).toHaveBeenCalled();
		expect(handlers).toEqual({});
		map.triggerRepaint.mockClear();
		const count = worker.told.length;
		motion.change(false);
		hide(false);
		await vi.advanceTimersByTimeAsync(500);
		expect(map.triggerRepaint).not.toHaveBeenCalled();
		expect(worker.told).toHaveLength(count);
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
		strokes.addAll(new Float32Array([0, 0, 1, 1, 0, 1, 1, 1, 1]));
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
