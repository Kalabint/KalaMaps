import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Handler = (e?: unknown) => void;
const made: FakeMap[] = [];
/** What a new map does once built: go idle, report an error, or nothing. */
let then: 'idle' | 'error' | 'hang' = 'idle';

class FakeMap {
	removed = false;
	handlers: Record<string, Handler> = {};
	constructor(public options: Record<string, unknown>) {
		made.push(this);
		queueMicrotask(() => {
			if (then === 'idle') this.handlers.idle?.();
			if (then === 'error') this.handlers.error?.({ error: new Error('tile') });
		});
	}
	once(name: string, h: Handler) {
		this.handlers[name] = h;
	}
	on(name: string, h: Handler) {
		this.handlers[name] = h;
	}
	getCanvas() {
		return {} as HTMLCanvasElement;
	}
	remove() {
		this.removed = true;
	}
}
vi.mock('maplibre-gl', () => ({ Map: FakeMap }));
vi.mock('$lib/utils/mapWorker', () => ({}));

import { quietStyle, renderBasemap } from '$lib/picture/basemap';

const STYLE = {
	version: 8 as const,
	sources: {},
	layers: [
		{ id: 'bg', type: 'background' },
		{ id: 'relief', type: 'raster', source: 'r' },
		{ id: 'road', type: 'line', source: 'o', 'source-layer': 'transportation' },
		{ id: 'road_name', type: 'symbol', source: 'o', 'source-layer': 'transportation_name' },
		{ id: 'poi', type: 'symbol', source: 'o', 'source-layer': 'poi' },
		{ id: 'town', type: 'symbol', source: 'o', 'source-layer': 'place', paint: {} }
	]
} as never;

const REQ = {
	view: { lat: 47, lng: 1, zoom: 10 },
	width: 1080,
	height: 1920,
	ground: 'night' as const,
	placeNames: false
};
const run = (signal = new AbortController().signal) => renderBasemap(REQ, signal);
const fetched = vi.fn(async (url: URL) => ({ ok: !!url, json: async () => STYLE }));

describe('quietStyle', () => {
	const ids = (names: boolean) => quietStyle(STYLE, names, 'day').layers.map((l) => l.id);

	it('draws place labels only while "Place names" is on, and no other label ever', () => {
		expect(ids(false)).toEqual(['bg', 'road']);
		expect(ids(true)).toEqual(['bg', 'road', 'town']);
	});
});

describe('renderBasemap', () => {
	beforeEach(() => {
		made.length = 0;
		then = 'idle';
		fetched.mockClear();
		vi.stubGlobal('fetch', fetched);
		HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage: vi.fn() })) as never;
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	const gone = () => {
		expect(made.every((m) => m.removed)).toBe(true);
		expect(document.body.children).toHaveLength(0);
	};

	it('draws at output size from the app map’s host and leaves no map behind', async () => {
		const out = await run();
		expect([out!.width, out!.height]).toEqual([1080, 1920]);
		expect(String(fetched.mock.calls[0][0])).toBe('https://tiles.openfreemap.org/styles/dark');
		expect(made).toHaveLength(1);
		expect(made[0].options).toMatchObject({ center: [1, 47], zoom: 10, pixelRatio: 2 });
		gone();
	});

	it('answers null when the map reports an error', async () => {
		then = 'error';
		expect(await run()).toBeNull();
		gone();
	});

	it('answers null when the style cannot be had', async () => {
		fetched.mockRejectedValueOnce(new Error('down'));
		expect(await run()).toBeNull();
		expect(made).toHaveLength(0);
		gone();
	});

	it('removes a map that is given up on, or takes too long', async () => {
		then = 'hang';
		const ctl = new AbortController();
		const given = run(ctl.signal);
		await vi.waitFor(() => expect(made).toHaveLength(1));
		ctl.abort();
		expect(await given).toBeNull();
		gone();

		vi.useFakeTimers();
		const slow = run();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(await slow).toBeNull();
		gone();
	});
});
