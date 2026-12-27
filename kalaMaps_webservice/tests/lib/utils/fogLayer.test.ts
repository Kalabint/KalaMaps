import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FADE } from '$lib/utils/fade';
import { DARKEN, mountDarkening } from '$lib/utils/darkening';
import {
	FOG_DEFAULTS,
	fogPaint,
	mountFog,
} from '$lib/utils/fogLayer';
import { dayLabel } from '$lib/utils/dayLabel';
import { fakeMap } from './fakeMap';

describe('fogPaint', () => {
	it('lifts what has been seen on the dark map instead of clearing to nothing', () => {
		const stops = (onDark: boolean) =>
			fogPaint(FOG_DEFAULTS, onDark)['heatmap-color'] as unknown[];
		expect(stops(false).at(-1)).toMatch(/, 0\)$/);
		expect(stops(true).at(-1)).not.toMatch(/, 0\)$/);
		expect(stops(true)[4]).toBe(stops(false)[4]); // the veil itself
	});

	it('veils zero density and clears from clearAt up', () => {
		const color = fogPaint({ ...FOG_DEFAULTS, veil: 0.6, clearAt: 0.2 })['heatmap-color'] as unknown[];
		expect(color.slice(3)).toEqual([
			0,
			'rgba(12, 14, 22, 0.6)',
			0.2,
			'rgba(12, 14, 22, 0)',
			1,
			'rgba(12, 14, 22, 0)'
		]);
	});

	it('keeps the colour stops strictly ascending at the ends of clearAt', () => {
		for (const clearAt of [0, 1]) {
			const stops = (fogPaint({ ...FOG_DEFAULTS, clearAt })['heatmap-color'] as unknown[])
				.slice(3)
				.filter((_, i) => i % 2 === 0) as number[];
			for (let i = 1; i < stops.length; i++) expect(stops[i]).toBeGreaterThan(stops[i - 1]);
		}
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
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	function mount(styleLoaded: boolean, veil = FOG_DEFAULTS.veil) {
		const f = fakeMap(styleLoaded);
		const dark = mountDarkening(f.map);
		dark.set(veil);
		const fog = mountFog(f.map, { ...FOG_DEFAULTS, veil }, dark);
		return { f, dark, fog };
	}

	it('waits for the fade, covers the shared layer with its heatmap, removes only its own', () => {
		const { f, dark, fog } = mount(true);
		fog.set('http://h/tiles/{z}/{x}/{y}');
		expect([...f.layers.keys()]).toEqual([DARKEN]);
		vi.advanceTimersByTime(FADE.ms);
		expect([...f.layers.keys()]).toEqual([DARKEN, 'fog-1']);
		fog.destroy();
		expect([...f.layers.keys()]).toEqual([DARKEN]);
		expect(f.sources.size).toBe(0);
		dark.destroy();
		expect(f.layers.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});

	it('paints the shared level, not its own, when another tool is darker', () => {
		const { f, dark, fog } = mount(true, 0.5);
		fog.set('http://h/a');
		vi.advanceTimersByTime(FADE.ms);
		const stop = () => (f.layers.get('fog-1')!['heatmap-color'] as unknown[])[4];
		expect(stop()).toBe('rgba(12, 14, 22, 0.5)');
		dark.set(0.9);
		expect(stop()).toBe('rgba(12, 14, 22, 0.9)');
		fog.paint({ ...FOG_DEFAULTS, veil: 0.2 });
		expect(stop()).toBe('rgba(12, 14, 22, 0.9)');
		fog.destroy();
		dark.destroy();
	});

	it('waits for the style, then applies the URL set meanwhile', () => {
		const { f, dark, fog } = mount(false);
		fog.set('http://h/a');
		expect(f.layers.size).toBe(0);
		f.fire('style.load');
		vi.advanceTimersByTime(FADE.ms);
		expect(f.layers.has(DARKEN)).toBe(true);
		expect(f.layers.has('fog-1')).toBe(true);
		// A later style.load does not add a second set.
		f.fire('style.load');
		expect([...f.layers.keys()]).toEqual([DARKEN, 'fog-1']);
		fog.destroy();
		dark.destroy();
	});

	it('destroyed during the fade, never adds the heatmap', () => {
		const { f, dark, fog } = mount(true);
		fog.set('http://h/a');
		fog.destroy();
		vi.advanceTimersByTime(FADE.ms);
		expect([...f.layers.keys()]).toEqual([DARKEN]);
		expect(f.sources.size).toBe(0);
		dark.destroy();
	});

	it('destroyed before the style loads, adds nothing', () => {
		const { f, dark, fog } = mount(false);
		fog.destroy();
		dark.destroy();
		f.fire('style.load');
		expect(f.layers.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});
});
