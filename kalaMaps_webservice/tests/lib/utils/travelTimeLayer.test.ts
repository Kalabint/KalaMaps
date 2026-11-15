import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { fakeMap } from './fakeMap';
import { mountTravelTime, REACH_LAYER, REACH_ORIGIN } from '$lib/utils/travelTimeLayer';
import { editingEndpoint, routingMode, setMapMode, travelTimeMode } from '$lib/stores/ui';

type Cfg = { id: string; props?: { data: { h3_index: string; minutes: number }[] } };

let fetches: { url: string; signal?: AbortSignal; done: (cells: unknown[]) => void }[] = [];

beforeEach(() => {
	vi.useFakeTimers();
	fetches = [];
	setMapMode(null);
	editingEndpoint.set(null);
	// A flood that answers when the test says so, or is aborted.
	vi.stubGlobal('fetch', (url: string, init?: { signal?: AbortSignal }) => {
		return new Promise((resolve, reject) => {
			init?.signal?.addEventListener('abort', () =>
				reject(new DOMException('Aborted', 'AbortError'))
			);
			fetches.push({
				url,
				signal: init?.signal,
				done: (cells) =>
					resolve({ ok: true, json: async () => ({ cells, elapsed_ms: 7 }) } as Response)
			});
		});
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function mount(minutes = 20) {
	const f = fakeMap(true);
	let layers: Cfg[] = [];
	const states: { loading: boolean; stats: unknown; origin: unknown; minutes: number }[] = [];
	const t = mountTravelTime(
		f.map,
		minutes,
		(l) => (layers = l as Cfg[]),
		(s) => states.push(s)
	);
	const click = (lat: number, lng: number) => f.fire('click', { lngLat: { lat, lng } });
	return { f, t, click, layers: () => layers, states };
}

const CELLS = [
	{ h3_index: 'a', minutes: 3 },
	{ h3_index: 'b', minutes: 12 },
	{ h3_index: 'c', minutes: 19 }
];

describe('mountTravelTime', () => {
	it('takes the click mode on mount: routing goes off', () => {
		setMapMode('routing');
		const { t } = mount();
		expect([get(travelTimeMode), get(routingMode)]).toEqual([true, false]);
		t.destroy();
	});

	it('a click sets the origin, sends one request after the debounce and draws the cells', async () => {
		const { t, click, layers, states } = mount();
		click(46.9, 7.4);
		click(46.95, 7.45);
		expect(fetches).toHaveLength(0);
		vi.advanceTimersByTime(300);
		expect(fetches.map((x) => x.url)).toEqual(['/api/reachability?lat=46.95&lon=7.45&minutes=20']);
		expect(states.at(-1)).toMatchObject({ loading: true });
		fetches[0].done(CELLS);
		await vi.advanceTimersByTimeAsync(0);
		expect(layers().map((l) => l.id)).toEqual([REACH_LAYER, REACH_ORIGIN]);
		expect(layers()[0].props!.data).toHaveLength(3);
		expect(states.at(-1)).toMatchObject({ loading: false, stats: { cellCount: 3, elapsedMs: 7 } });
		t.destroy();
	});

	it('a smaller budget filters the cached flood; a larger one asks again', async () => {
		const { t, click, layers } = mount();
		click(46.9, 7.4);
		vi.advanceTimersByTime(300);
		fetches[0].done(CELLS);
		await vi.advanceTimersByTimeAsync(0);
		t.budget(10);
		expect(fetches).toHaveLength(1);
		expect(layers()[0].props!.data.map((c) => c.h3_index)).toEqual(['a']);
		t.budget(30);
		vi.advanceTimersByTime(300);
		expect(fetches).toHaveLength(2);
		expect(fetches[1].url).toContain('minutes=30');
		t.destroy();
	});

	it('ignores the click while a route endpoint is re-picked or after another mode took it', () => {
		const { t, click } = mount();
		editingEndpoint.set('end');
		click(46.9, 7.4);
		editingEndpoint.set(null);
		setMapMode('routing');
		click(46.9, 7.4);
		vi.advanceTimersByTime(1000);
		expect(fetches).toHaveLength(0);
		t.destroy();
	});

	it('destroy removes the click handler, aborts the request and releases the mode', () => {
		const { f, t, click } = mount();
		expect(f.listeners()).toBe(1);
		click(46.9, 7.4);
		vi.advanceTimersByTime(300);
		expect(fetches).toHaveLength(1);
		t.destroy();
		expect(f.listeners()).toBe(0);
		expect(fetches[0].signal?.aborted).toBe(true);
		expect(get(travelTimeMode)).toBe(false);
	});

	it('destroy leaves a mode that took over alone; a pending debounce sends nothing', () => {
		const { t, click } = mount();
		click(46.9, 7.4);
		setMapMode('routing');
		t.destroy();
		expect(get(routingMode)).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(fetches).toHaveLength(0);
	});

	it('a newer origin aborts the request in flight', () => {
		const { t, click } = mount();
		click(46.9, 7.4);
		vi.advanceTimersByTime(300);
		click(46.8, 7.3);
		vi.advanceTimersByTime(300);
		expect(fetches[0].signal?.aborted).toBe(true);
		expect(fetches[1].signal?.aborted).toBe(false);
		t.destroy();
	});
});
