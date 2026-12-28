import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { applyMapLook, mapDark } from '$lib/theme';
import {
	DARKEN,
	DARK_SHARE,
	darkBackdrop,
	groundHold,
	mountDarkening
} from '$lib/utils/darkening';
import { FADE } from '$lib/utils/fade';
import { fakeMap } from './fakeMap';

describe('darkBackdrop', () => {
	it('composites the darkening over the basemap background', () => {
		expect(darkBackdrop(0.75)).toBe('rgb(71, 72, 77)');
		expect(darkBackdrop(0)).toBe('rgb(248, 244, 240)');
		expect(darkBackdrop(0, true)).toBe('rgb(32, 34, 37)');
	});
});

describe('mountDarkening', () => {
	it('lays only a share of the level on the dark map, and the whole of it on the bright one', () => {
		const f = fakeMap(true);
		const d = mountDarkening(f.map);
		const seen: number[] = [];
		d.onlevel((l) => seen.push(l));
		d.ground(true);
		d.set(0.8);
		expect(f.layers.get(DARKEN)!['background-opacity']).toBeCloseTo(0.8 * DARK_SHARE);
		d.ground(false);
		expect(f.layers.get(DARKEN)!['background-opacity']).toBe(0.8);
		expect(seen).toEqual([0.8 * DARK_SHARE, 0.8]);
		d.destroy();
	});

	it('is one layer that fades in, follows the level, and fades out and goes at 0', () => {
		vi.useFakeTimers();
		try {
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
			expect(f.layers.get(DARKEN)!['background-opacity']).toBe(0);
			// Back on during the fade-out: the same layer, back to the level.
			d.set(0.5);
			vi.advanceTimersByTime(FADE.ms * 2);
			expect(f.layers.get(DARKEN)!['background-opacity']).toBe(0.5);
			d.set(0);
			vi.advanceTimersByTime(FADE.ms - 1);
			expect(f.layers.size).toBe(1);
			vi.advanceTimersByTime(1);
			expect(f.layers.size).toBe(0);
			d.destroy();
			expect(f.listeners()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('goes at once when destroyed mid-fade', () => {
		vi.useFakeTimers();
		try {
			const f = fakeMap(true);
			const d = mountDarkening(f.map);
			d.set(0.6);
			d.set(0);
			d.destroy();
			expect(f.layers.size).toBe(0);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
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
		// Uncovered from 0, then to the level once that frame is drawn.
		expect(f.layers.get(DARKEN)).toMatchObject({
			'layout:visibility': 'visible',
			'background-opacity': 0,
			'background-opacity-transition': { duration: 0, delay: 0 }
		});
		f.fire('render');
		expect(f.layers.get(DARKEN)).toMatchObject({
			'background-opacity': 0.5,
			'background-opacity-transition': { duration: FADE.ms, delay: 0 }
		});
		d.set(0.5);
		expect(seen).toEqual([0.5]);
		d.destroy();
		expect(f.layers.size).toBe(0);
	});
});

describe('groundHold', () => {
	const heat = { dim: 0.75, darkGround: true };
	const fog = { dim: 0.75, darkGround: false };
	const flow = { darkGround: true };

	beforeEach(() => applyMapLook('bright'));
	afterEach(() => delete document.documentElement.dataset.map);

	it('holds the map dark under a tool that draws light, and only then', () => {
		const hold = groundHold();
		for (const tool of [heat, flow]) {
			hold([tool]);
			expect(get(mapDark)).toBe(true);
			hold([]);
			expect(get(mapDark)).toBe(false);
		}
	});

	it('leaves the preference under a dim alone, the fog', () => {
		const hold = groundHold();
		hold([fog]);
		expect(get(mapDark)).toBe(false);
		hold([fog, heat]);
		expect(get(mapDark)).toBe(true);
		hold([fog]);
		expect(get(mapDark)).toBe(false);
	});

	it('keeps it while one of two is left', () => {
		const hold = groundHold();
		hold([heat, flow]);
		hold([flow]);
		expect(get(mapDark)).toBe(true);
		hold([]); // the last one off, or the page left
		expect(get(mapDark)).toBe(false);
	});

	it('leaves the ground to a preference changed meanwhile', () => {
		const hold = groundHold();
		hold([heat]);
		applyMapLook('dark');
		hold([]);
		expect(get(mapDark)).toBe(true);
		hold([heat]);
		applyMapLook('bright');
		expect(get(mapDark)).toBe(true);
		hold([]);
		expect(get(mapDark)).toBe(false);
	});
});
