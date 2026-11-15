import { describe, it, expect } from 'vitest';
import { DARKEN, darkBackdrop, mountDarkening } from '$lib/utils/darkening';
import { FADE } from '$lib/utils/fade';
import { fakeMap } from './fakeMap';

describe('darkBackdrop', () => {
	it('composites the darkening over the basemap background', () => {
		expect(darkBackdrop(0.75)).toBe('rgb(71, 72, 77)');
		expect(darkBackdrop(0)).toBe('rgb(248, 244, 240)');
	});
});

describe('mountDarkening', () => {
	it('is one layer that fades in, follows the level, and goes at 0', () => {
		const f = fakeMap(true);
		const d = mountDarkening(f.map);
		expect(f.layers.size).toBe(0);
		d.set(0.6);
		expect([...f.layers.keys()]).toEqual([DARKEN]);
		expect(f.layers.get(DARKEN)).toMatchObject({
			'background-opacity': 0.6,
			'background-opacity-transition': { duration: FADE.ms }
		});
		d.set(0.9);
		expect(f.layers.get(DARKEN)!['background-opacity']).toBe(0.9);
		expect(f.layers.size).toBe(1);
		d.set(0);
		expect(f.layers.size).toBe(0);
		d.destroy();
		expect(f.listeners()).toBe(0);
	});

	it('hides under a tool that paints it, tells listeners the level, waits for the style', () => {
		const f = fakeMap(false);
		const d = mountDarkening(f.map);
		const seen: number[] = [];
		d.onlevel((l) => seen.push(l));
		d.set(0.5);
		d.cover(true);
		expect(f.layers.size).toBe(0);
		f.fire('style.load');
		expect(f.layers.get(DARKEN)!['layout:visibility']).toBe('none');
		d.cover(false);
		expect(f.layers.get(DARKEN)!['layout:visibility']).toBe('visible');
		d.set(0.5);
		expect(seen).toEqual([0.5]);
		d.destroy();
		expect(f.layers.size).toBe(0);
	});
});
