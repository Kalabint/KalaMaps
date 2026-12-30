import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { fakeMap } from './fakeMap';
import { mountTraffic, nextPlayBin, TRAFFIC_LAYER, weekWarmOrder } from '$lib/utils/trafficLayer';
import { collapseMode, selectedTimeBin, colorMode } from '$lib/stores/h3HeatmapStore';
import { setMapMode } from '$lib/stores/ui';
import { recordDeckTile } from '$lib/utils/tileCache';

type Cfg = {
	id: string;
	pickable: boolean;
	props: {
		data: string;
		onHover: (i: { object?: unknown }) => void;
		onClick: (i: { object?: unknown }) => boolean;
	};
};

let fetches: { url: string }[] = [];
/** The requests sent and not yet answered. */
const held: (() => void)[] = [];

beforeEach(() => {
	vi.useFakeTimers();
	fetches = [];
	setMapMode(null);
	collapseMode.set('all');
	selectedTimeBin.set(5);
	colorMode.set('speed');
	// A tile arrives when the test lets it.
	vi.stubGlobal('fetch', (url: string) => {
		fetches.push({ url });
		return new Promise((resolve) =>
			held.push(() => resolve({ ok: true, json: async () => [] }))
		);
	});
});
/** Answer every held request, and those sent as a result, so the tile queue is empty again. */
async function drain() {
	while (held.length > 0) {
		held.shift()!();
		await vi.advanceTimersByTimeAsync(0);
	}
}
afterEach(async () => {
	await drain();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function mount(h3Mode: 'heavy' | 'light' = 'heavy') {
	const f = fakeMap(true);
	let layers: Cfg[] = [];
	const states: unknown[] = [];
	const t = mountTraffic(
		f.map,
		h3Mode,
		(l) => (layers = l as Cfg[]),
		(s) => states.push(s)
	);
	return { f, t, layers: () => layers, states };
}

const CELL = { h3_index: '8c1f91a4b2c41ff', n: 10, p50: 40 };

describe('mountTraffic', () => {
	it('hands out one pickable deck layer, rebuilt when a filter changes', () => {
		const { t, layers } = mount();
		expect(layers().map((l) => l.id)).toEqual([TRAFFIC_LAYER]);
		expect(layers()[0].pickable).toBe(true);
		expect(layers()[0].props.data).toBe('/api/h3-cells/{z}/{x}/{y}?time_bin=5&collapse=all');
		collapseMode.set('day');
		expect(layers()[0].props.data).toBe('/api/h3-cells/{z}/{x}/{y}?time_bin=5&collapse=day');
		t.destroy();
	});

	it('destroy removes its moveend and zoomend handlers and withdraws the tiles still waiting', async () => {
		const { f, t } = mount();
		expect(f.listeners()).toBe(2);
		recordDeckTile(12, 2145, 1434);
		collapseMode.set('day');
		vi.advanceTimersByTime(300);
		expect(fetches.length).toBeGreaterThan(0);
		t.destroy();
		expect(f.listeners()).toBe(0);
		// 24 hours of one tile were asked for; only those already sent ever go out.
		const n = fetches.length;
		expect(n).toBeLessThanOrEqual(8);
		await drain();
		f.fire('moveend');
		vi.advanceTimersByTime(2000);
		expect(fetches.length).toBe(n);
	});

	it('a click on a cell pins it and is handled; a second click unpins', () => {
		const { t, layers, states } = mount();
		const click = layers()[0].props.onClick;
		expect(click({ object: CELL })).toBe(true);
		vi.advanceTimersByTime(20);
		expect(states.at(-1)).toMatchObject({ pinned: CELL });
		expect(click({ object: CELL })).toBe(true);
		vi.advanceTimersByTime(20);
		expect(states.at(-1)).toMatchObject({ pinned: null });
		expect(click({})).toBe(false);
		t.destroy();
	});

	it('drops the hover card when a mode takes the click', () => {
		const { t, layers, states } = mount();
		layers()[0].props.onHover({ object: CELL });
		vi.advanceTimersByTime(20);
		expect(states.at(-1)).toMatchObject({ hover: CELL });
		setMapMode('routing');
		vi.advanceTimersByTime(20);
		expect(states.at(-1)).toMatchObject({ hover: null });
		t.destroy();
	});

	it('light ingest has no Week: a Week left in the store becomes 24h avg', () => {
		collapseMode.set('none');
		const { t, layers } = mount('light');
		expect(get(collapseMode)).toBe('day');
		expect(layers()[0].props.data).toContain('collapse=day');
		t.destroy();
	});

	it('24h avg clamps an hour-of-week bin to its hour', () => {
		selectedTimeBin.set(50);
		const { t } = mount();
		collapseMode.set('day');
		expect(get(selectedTimeBin)).toBe(2);
		t.destroy();
	});
});

describe('player order', () => {
	it('24h avg steps the hours and wraps', () => {
		expect(nextPlayBin(5, 'day')).toBe(6);
		expect(nextPlayBin(23, 'day')).toBe(0);
	});
	it('Week steps the days at the same hour and wraps', () => {
		expect(nextPlayBin(2 * 24 + 7, 'none')).toBe(3 * 24 + 7);
		expect(nextPlayBin(6 * 24 + 7, 'none')).toBe(7);
	});
	it('the Week warm-up starts with the hour shown on all days and covers every bin once', () => {
		const o = weekWarmOrder(9);
		expect(o.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 5, 6].map((d) => d * 24 + 9));
		expect(new Set(o).size).toBe(168);
	});

	it('takes the ring around a loaded view into stock, none while the player runs', async () => {
		collapseMode.set('day');
		const f = mount();
		await drain();
		const load = f.layers()[0].props as unknown as {
			onViewportLoad: (t: { index: { z: number; x: number; y: number } }[]) => void;
		};
		fetches.length = 0;
		load.onViewportLoad([{ index: { z: 6, x: 10, y: 20 } }]);
		await drain();
		const ring = fetches.map((r) => r.url).filter((u) => u.includes('time_bin=5&'));
		expect(ring).toHaveLength(8);
		expect(ring.some((u) => u.includes('/6/10/20?'))).toBe(false);
		f.t.togglePlay();
		fetches.length = 0;
		load.onViewportLoad([{ index: { z: 6, x: 40, y: 20 } }]);
		await drain();
		expect(fetches.some((r) => r.url.includes('/6/39/'))).toBe(false);
		f.t.destroy();
	});
});
