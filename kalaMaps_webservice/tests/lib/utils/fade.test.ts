import { describe, it, expect } from 'vitest';
import { FADE, addFaded, fadeAlpha, fadePaint } from '$lib/utils/fade';
import { fakeMap } from './fakeMap';

describe('fade', () => {
	it('ramps 0 to 1 over FADE.ms and clamps', () => {
		expect(fadeAlpha(-5)).toBe(0);
		expect(fadeAlpha(FADE.ms / 2)).toBe(0.5);
		expect(fadeAlpha(FADE.ms * 3)).toBe(1);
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
