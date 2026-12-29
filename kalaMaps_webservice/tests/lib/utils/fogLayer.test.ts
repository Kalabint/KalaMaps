import { describe, it, expect } from 'vitest';
import { FOG_DEFAULTS, fogPaint, mountFog } from '$lib/utils/fogLayer';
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
