import { describe, it, expect } from 'vitest';
import { FOG_DEFAULTS, fogPaint, veilBackdrop, veilPaint } from '$lib/utils/fogLayer';
import { dayLabel } from '$lib/utils/dayLabel';

describe('fogPaint', () => {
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

describe('veil', () => {
	it('paints the zero-density colour at the veil opacity', () => {
		expect(veilPaint({ ...FOG_DEFAULTS, veil: 0.6 })).toEqual({
			'background-color': 'rgb(12, 14, 22)',
			'background-opacity': 0.6
		});
	});

	it('composites the veil over the basemap background for the map container', () => {
		expect(veilBackdrop({ ...FOG_DEFAULTS, veil: 0.75 })).toBe('rgb(71, 72, 77)');
		expect(veilBackdrop({ ...FOG_DEFAULTS, veil: 0 })).toBe('rgb(248, 244, 240)');
	});
});

describe('dayLabel', () => {
	it('is dd.mm.yyyy in local time', () => {
		expect(dayLabel(new Date(2026, 8, 3, 23, 59))).toBe('03.09.2026');
	});
});
