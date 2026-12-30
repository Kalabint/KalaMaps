import { describe, it, expect, vi } from 'vitest';
import {
	FADE,
	addFaded,
	deckFader,
	fadeAlpha,
	fadePaint,
	fadeTo,
	layerScope,
	stackedAlpha
} from '$lib/utils/fade';
import { fakeMap } from './fakeMap';

describe('fade', () => {
	it('ramps 0 to 1 over FADE.ms and clamps', () => {
		expect(fadeAlpha(-5)).toBe(0);
		expect(fadeAlpha(FADE.ms / 2)).toBe(0.5);
		expect(fadeAlpha(FADE.ms * 3)).toBe(1);
	});

	it('ramps stacked points by a power, so a turned fade stays continuous', () => {
		expect([stackedAlpha(0), stackedAlpha(1)]).toEqual([0, 1]);
		expect(stackedAlpha(0.5)).toBe(0.25);
		expect(stackedAlpha(0.8) * stackedAlpha(0.5)).toBeCloseTo(stackedAlpha(0.4));
	});

	it('hides a layer and sets how its opacity moves', () => {
		expect(fadePaint('x-opacity')).toEqual({ 'x-opacity-transition': { duration: FADE.ms }, 'x-opacity': 0 });
		expect(fadePaint('x-opacity', 0)['x-opacity-transition']).toEqual({ duration: 0 });
	});

	it('adds at 0 then sets the target', () => {
		const f = fakeMap(true);
		const spec = { id: 'v', type: 'background', paint: { 'background-color': 'red' } } as never;
		addFaded(f.map, spec, 'background-opacity', 0.75);
		expect(f.layers.get('v')).toMatchObject({ 'background-color': 'red', 'background-opacity': 0.75 });
	});
});

describe('fadeTo', () => {
	it("moves the layer's own opacity property over the fade", () => {
		const f = fakeMap(true);
		f.map.addLayer({ id: 'h', type: 'heatmap', source: 's' } as never);
		fadeTo(f.map, 'h', 0.4);
		expect(f.layers.get('h')).toEqual({
			'heatmap-opacity-transition': { duration: FADE.ms, delay: 0 },
			'heatmap-opacity': 0.4
		});
		fadeTo(f.map, 'gone', 1);
		expect(f.layers.has('gone')).toBe(false);
	});
});

describe('layerScope', () => {
	const raster = (id: string, paint: object = {}) =>
		({ id, type: 'raster', source: 's', paint }) as never;

	it('fades the layers its owner added out, then calls done', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap(true);
			f.map.addLayer({ id: 'basemap', type: 'background' } as never);
			const s = layerScope(f.map);
			s.map.addLayer(raster('a', { 'raster-opacity': 0.8 }));
			s.map.addLayer(raster('b'));
			let done = 0;
			s.out(() => done++);
			expect(f.layers.get('a')!['raster-opacity']).toBe(0);
			expect(f.layers.get('b')).toMatchObject({
				'raster-opacity': 0,
				'raster-opacity-transition': { duration: FADE.ms, delay: 0 }
			});
			expect(f.layers.get('basemap')).toEqual({});
			s.out(() => done++);
			vi.advanceTimersByTime(FADE.ms);
			expect(done).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('back() reverses to what the owner last set, done never runs', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap(true);
			const s = layerScope(f.map);
			s.map.addLayer(raster('a', { 'raster-opacity': 0.8 }));
			// A source swap's hidden layer: left at 0, its reveal kept for back().
			s.map.addLayer(raster('pending', { 'raster-opacity': 0, 'raster-opacity-transition': { duration: 0 } }));
			let done = 0;
			s.out(() => done++);
			s.map.setPaintProperty('a', 'raster-opacity', 0.6);
			s.map.setPaintProperty('pending', 'raster-opacity', 1);
			// Added while fading out: hidden at once.
			s.map.addLayer(raster('late', { 'raster-opacity': 0.5 }));
			expect(f.layers.get('late')).toMatchObject({ 'raster-opacity': 0, 'raster-opacity-transition': { duration: 0, delay: 0 } });
			expect(f.layers.get('pending')).toEqual({ 'raster-opacity': 0, 'raster-opacity-transition': { duration: 0 } });
			s.back();
			vi.advanceTimersByTime(FADE.ms * 2);
			expect(done).toBe(0);
			expect(f.layers.get('a')!['raster-opacity']).toBe(0.6);
			expect(f.layers.get('pending')!['raster-opacity']).toBe(1);
			expect(f.layers.get('late')!['raster-opacity']).toBe(0.5);
			// Out again after back: one fade, one done.
			s.out(() => done++);
			vi.advanceTimersByTime(FADE.ms);
			expect(done).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('tells a layer that draws itself how to fade, out, back, and added while fading', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap(true);
			const s = layerScope(f.map);
			const own = (id: string) => ({ id, type: 'custom' as const, render: () => {}, fadeTo: vi.fn() });
			const a = own('a');
			s.map.addLayer(a as never);
			expect(a.fadeTo).not.toHaveBeenCalled();
			s.out(() => {});
			expect(a.fadeTo.mock.calls).toEqual([[0, FADE.ms]]);
			const late = own('late');
			s.map.addLayer(late as never);
			expect(late.fadeTo.mock.calls).toEqual([[0, 0]]);
			s.back();
			expect(a.fadeTo).toHaveBeenLastCalledWith(1, FADE.ms);
			expect(late.fadeTo).toHaveBeenLastCalledWith(1, FADE.ms);
			s.map.removeLayer('a');
			s.out(() => {});
			expect(a.fadeTo).toHaveBeenCalledTimes(2);
			// It has no paint: nothing is set on it.
			expect(f.layers.get('late')).toEqual({});
			s.cancel();
		} finally {
			vi.useRealTimers();
		}
	});

	it('cancel() drops a pending done; a layer removed is not restored', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap(true);
			const s = layerScope(f.map);
			s.map.addLayer(raster('a'));
			let done = 0;
			s.out(() => done++);
			s.map.removeLayer('a');
			s.cancel();
			vi.advanceTimersByTime(FADE.ms * 2);
			expect(done).toBe(0);
			expect(vi.getTimerCount()).toBe(0);
			expect(f.layers.size).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('deckFader', () => {
	const L = (id: string, extra: object = {}) => ({ id, type: 'PathLayer', ...extra });
	const ids = (fr: ReturnType<ReturnType<typeof deckFader>['frame']>) =>
		fr.layers.map((l) => `${l.config.id}:${l.alpha.toFixed(2)}${l.leaving ? '-' : ''}`);

	it('fades a new layer in from the frame after its first draw', () => {
		const d = deckFader();
		let fr = d.frame([L('a')], 0);
		expect(ids(fr)).toEqual(['a:0.00']);
		expect(fr.waiting && !fr.running).toBe(true);
		d.begin(100);
		fr = d.frame([L('a')], 100 + FADE.ms / 2);
		expect(ids(fr)).toEqual(['a:0.50']);
		expect(fr.running).toBe(true);
		fr = d.frame([L('a')], 100 + FADE.ms);
		expect(ids(fr)).toEqual(['a:1.00']);
		expect(fr.running || fr.waiting).toBe(false);
	});

	it('keeps a removed layer in its place with its last config, unpickable, until it has faded out', () => {
		const d = deckFader();
		const live = L('live');
		d.frame([L('cloud'), L('tool'), live], 0);
		d.begin(0);
		d.frame([L('cloud'), L('tool'), live], FADE.ms);
		let fr = d.frame([L('cloud'), live], 1000);
		expect(ids(fr)).toEqual(['cloud:1.00', 'tool:1.00-', 'live:1.00']);
		fr = d.frame([L('cloud'), live], 1000 + FADE.ms / 4);
		expect(ids(fr)).toEqual(['cloud:1.00', 'tool:0.75-', 'live:1.00']);
		// The live layer stays last, at full.
		expect(fr.layers.at(-1)!.config).toBe(live);
		fr = d.frame([L('cloud'), live], 1000 + FADE.ms);
		expect(ids(fr)).toEqual(['cloud:1.00', 'live:1.00']);
		expect(fr.running).toBe(false);
	});

	it('turned round mid-fade continues from where it is, one layer, never two', () => {
		const d = deckFader();
		d.frame([L('a')], 0);
		d.begin(0);
		d.frame([L('a')], FADE.ms);
		d.frame([], 1000);
		let fr = d.frame([], 1000 + FADE.ms * 0.75);
		expect(ids(fr)).toEqual(['a:0.25-']);
		fr = d.frame([L('a', { data: 2 })], 1000 + FADE.ms * 0.75);
		expect(ids(fr)).toEqual(['a:0.25']);
		expect(fr.layers[0].config.data).toBe(2);
		fr = d.frame([L('a')], 1000 + FADE.ms * 1.5);
		expect(ids(fr)).toEqual(['a:1.00']);
		// A burst of on/off at 0-200 ms leaves the list as it ends.
		let t = 2000;
		for (let i = 0; i < 9; i++) d.frame(i % 2 ? [L('a')] : [], (t += (i * 37) % 200));
		fr = d.frame([], (t += FADE.ms));
		expect(ids(fr)).toEqual([]);
		expect(fr.running || fr.waiting).toBe(false);
	});

	it('a layer turned invisible fades out drawn as it last was, then is passed on hidden', () => {
		const d = deckFader();
		d.frame([L('a', { data: 1 })], 0);
		d.begin(0);
		d.frame([L('a', { data: 1 })], FADE.ms);
		let fr = d.frame([L('a', { visible: false, data: 2 })], 1000);
		expect(fr.layers[0].config).toMatchObject({ data: 1 });
		expect(fr.layers[0].leaving).toBe(true);
		fr = d.frame([L('a', { visible: false, data: 2 })], 1000 + FADE.ms);
		expect(fr.layers[0].config).toMatchObject({ visible: false, data: 2 });
		expect(fr.layers[0].alpha).toBe(1);
	});

	it('a layer gone before its first draw is dropped at once', () => {
		const d = deckFader();
		d.frame([L('a')], 0);
		const fr = d.frame([], 10);
		expect(fr.layers).toEqual([]);
		expect(fr.running || fr.waiting).toBe(false);
	});
});
