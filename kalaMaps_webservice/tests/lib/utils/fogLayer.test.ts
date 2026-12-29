import { describe, it, expect, vi, afterEach } from 'vitest';
import { FOG_DEFAULTS, fogPaint, mountFog, tilesAhead } from '$lib/utils/fogLayer';
import type { Box } from '$lib/utils/fogLayer';
import { dayLabel } from '$lib/utils/dayLabel';
import { fakeMap } from './fakeMap';

describe('fogPaint', () => {
	it('draws the heatmap in no colour: the cover reads what it counts', () => {
		const color = fogPaint(FOG_DEFAULTS)['heatmap-color'] as unknown[];
		expect(color.slice(3)).toEqual([0, 'rgba(0, 0, 0, 0)', 1, 'rgba(0, 0, 0, 0)']);
	});

	it('interpolates the radius stops exponentially by zoom', () => {
		const r = fogPaint({ ...FOG_DEFAULTS, radius: [[4, 3], [16, 30]] })['heatmap-radius'];
		expect(r).toEqual(['interpolate', ['exponential', 2], ['zoom'], 4, 3, 16, 30]);
	});
});

describe('dayLabel', () => {
	it('is dd.mm.yyyy in local time', () => {
		expect(dayLabel(new Date(2026, 8, 3, 23, 59))).toBe('03.09.2026');
	});
});

describe('mountFog', () => {
	function mount(styleLoaded: boolean) {
		const f = fakeMap(styleLoaded);
		const fog = mountFog(f.map, FOG_DEFAULTS, { onDark: false });
		return { f, fog };
	}

	it('puts the heatmap under its cover and takes both off at once', () => {
		const { f, fog } = mount(true);
		fog.set('http://h/tiles/{z}/{x}/{y}');
		expect([...f.layers.keys()]).toEqual(['fog-cover', 'fog-1']);
		fog.destroy();
		expect(f.layers.size).toBe(0);
		expect(f.sources.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});

	it('waits for the style, then applies the URL set meanwhile', () => {
		const { f, fog } = mount(false);
		fog.set('http://h/a');
		expect(f.layers.size).toBe(0);
		f.fire('style.load');
		expect([...f.layers.keys()]).toEqual(['fog-cover', 'fog-1']);
		expect(f.sources.get('fog-1')!.tiles).toEqual(['http://h/a']);
		// A later style.load does not add a second set.
		f.fire('style.load');
		expect(f.layers.size).toBe(2);
		fog.destroy();
	});

	it('destroyed before the style loads, adds nothing', () => {
		const { f, fog } = mount(false);
		fog.destroy();
		f.fire('style.load');
		expect(f.layers.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});
});

describe('tilesAhead', () => {
	// This view lies within one tile of level 12.
	const box: Box = [2000.1 / 4096, 1200.1 / 4096, 2000.9 / 4096, 1200.9 / 4096];

	it('asks for one level out first, then the ring of a view grown by half', () => {
		const tiles = tilesAhead(12, box);
		expect(tiles[0]).toEqual([11, 1000, 600]);
		const out = tiles.filter(([z]) => z === 11);
		expect(tiles.slice(0, out.length)).toEqual(out);
		const around = tiles.slice(out.length);
		expect(around).toHaveLength(8);
		expect(around).not.toContainEqual([12, 2000, 1200]);
		expect(around).toContainEqual([12, 1999, 1199]);
	});

	it('takes the level of the rounded zoom, as the track points do', () => {
		expect(tilesAhead(11.6, box).at(-1)![0]).toBe(12);
		expect(tilesAhead(12.4, box).at(-1)![0]).toBe(12);
	});

	it('asks for at most 12, on the world and none twice', () => {
		const tiles = tilesAhead(4, [-0.2, -0.1, 1.2, 0.6]);
		expect(tiles).toHaveLength(12);
		expect(new Set(tiles.map(String)).size).toBe(12);
		for (const [z, x, y] of tiles) {
			expect(x).toBeGreaterThanOrEqual(0);
			expect(x).toBeLessThan(2 ** z);
			expect(y).toBeGreaterThanOrEqual(0);
			expect(y).toBeLessThan(2 ** z);
		}
	});

	it('asks for no level out where there is none', () => {
		expect(tilesAhead(0, [0.4, 0.4, 0.6, 0.6]).every(([z]) => z === 0)).toBe(true);
	});
});

describe('fetching ahead', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function mount(saveData = false) {
		vi.useFakeTimers();
		const calls: { url: string; signal: AbortSignal; done: () => void }[] = [];
		vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
		vi.stubGlobal('navigator', { connection: { saveData } });
		vi.stubGlobal(
			'fetch',
			(url: string, o: { signal: AbortSignal }) =>
				new Promise((resolve) => {
					const done = () => resolve({ arrayBuffer: () => Promise.resolve() });
					calls.push({ url, signal: o.signal, done });
				})
		);
		const f = fakeMap(true);
		let moving = false;
		Object.assign(f.map, {
			isMoving: () => moving,
			triggerRepaint: () => {},
			isSourceLoaded: () => true,
			getZoom: () => 12,
			// A view of a few tiles.
			getBounds: () => ({
				getWest: () => 8,
				getEast: () => 8.3,
				getNorth: () => 47.2,
				getSouth: () => 47
			}),
			getPaintProperty: () => 1
		});
		const fog = mountFog(f.map, FOG_DEFAULTS, { onDark: false });
		fog.set('http://h/{z}/{x}/{y}?q');
		f.fire('sourcedata');
		const move = (v: boolean) => {
			moving = v;
			f.fire(v ? 'movestart' : 'moveend');
		};
		return { f, fog, calls, move };
	}

	it('fetches two at a time, each URL once', async () => {
		const { fog, calls, f } = mount();
		await vi.advanceTimersByTimeAsync(250);
		expect(calls).toHaveLength(2);
		expect(calls[0].url).toMatch(/^http:\/\/h\/11\/\d+\/\d+\?q$/);
		for (let i = 0; i < calls.length; i++) {
			calls[i].done();
			await vi.advanceTimersByTimeAsync(0);
		}
		const all = calls.length;
		expect(new Set(calls.map((c) => c.url)).size).toBe(all);
		f.fire('moveend');
		await vi.advanceTimersByTimeAsync(250);
		expect(calls).toHaveLength(all);
		fog.destroy();
	});

	it('stops when the view moves on and asks again once it rests', async () => {
		const { fog, calls, move } = mount();
		await vi.advanceTimersByTimeAsync(250);
		move(true);
		expect(calls.map((c) => c.signal.aborted)).toEqual([true, true]);
		move(false);
		await vi.advanceTimersByTimeAsync(250);
		expect(calls.slice(2).map((c) => c.url)).toEqual(calls.slice(0, 2).map((c) => c.url));
		fog.destroy();
		expect(calls.every((c) => c.signal.aborted)).toBe(true);
	});

	it('fetches nothing on a data-saving connection', async () => {
		const { fog, calls } = mount(true);
		await vi.advanceTimersByTimeAsync(1000);
		expect(calls).toHaveLength(0);
		fog.destroy();
	});
});
