import { describe, it, expect } from 'vitest';
import {
	FOG_DEFAULTS,
	VEIL,
	fogPaint,
	mountFog,
	veilBackdrop,
	veilPaint,
	type FogMap
} from '$lib/utils/fogLayer';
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

/** A map that records what is on it; `styleLoaded` gates addLayer as MapLibre does. */
function fakeMap(styleLoaded: boolean) {
	const layers = new Map<string, Record<string, unknown>>();
	const sources = new Set<string>();
	const handlers = new Map<string, (() => void)[]>();
	const map = {
		addSource: (id: string) => sources.add(id),
		removeSource: (id: string) => sources.delete(id),
		getSource: (id: string) => sources.has(id) || undefined,
		addLayer: (spec: { id: string; paint: Record<string, unknown> }) => {
			if (!styleLoaded) throw new Error('Style is not done loading');
			layers.set(spec.id, { ...spec.paint });
		},
		removeLayer: (id: string) => layers.delete(id),
		getLayer: (id: string) => layers.get(id),
		setPaintProperty: (id: string, k: string, v: unknown) => (layers.get(id)![k] = v),
		setLayoutProperty: () => {},
		isSourceLoaded: () => false,
		on: (ev: string, fn: () => void) => handlers.set(ev, [...(handlers.get(ev) ?? []), fn]),
		off: (ev: string, fn: () => void) =>
			handlers.set(ev, (handlers.get(ev) ?? []).filter((h) => h !== fn))
	};
	return {
		map: map as unknown as FogMap,
		layers,
		sources,
		fire(ev: string) {
			if (ev === 'style.load') styleLoaded = true;
			for (const fn of [...(handlers.get(ev) ?? [])]) fn();
		},
		listeners: () => [...handlers.values()].reduce((n, l) => n + l.length, 0)
	};
}

describe('mountFog', () => {
	it('puts the veil on a loaded style and removes everything on destroy', () => {
		const f = fakeMap(true);
		const fog = mountFog(f.map, FOG_DEFAULTS);
		fog.set('http://h/tiles/{z}/{x}/{y}');
		expect([...f.layers.keys()]).toEqual([VEIL, 'fog-1']);
		fog.destroy();
		expect(f.layers.size).toBe(0);
		expect(f.sources.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});

	it('waits for the style, then applies the URL and paint set meanwhile', () => {
		const f = fakeMap(false);
		const fog = mountFog(f.map, FOG_DEFAULTS);
		fog.set('http://h/a');
		fog.paint({ ...FOG_DEFAULTS, veil: 0.5 });
		expect(f.layers.size).toBe(0);
		f.fire('style.load');
		expect(f.layers.get(VEIL)!['background-opacity']).toBe(0.5);
		expect(f.layers.has('fog-1')).toBe(true);
		// A later style.load does not add a second set.
		f.fire('style.load');
		expect([...f.layers.keys()]).toEqual([VEIL, 'fog-1']);
		fog.paint({ ...FOG_DEFAULTS, veil: 0.3 });
		expect(f.layers.get(VEIL)!['background-opacity']).toBe(0.3);
	});

	it('destroyed before the style loads, adds nothing', () => {
		const f = fakeMap(false);
		const fog = mountFog(f.map, FOG_DEFAULTS);
		fog.destroy();
		f.fire('style.load');
		expect(f.layers.size).toBe(0);
		expect(f.listeners()).toBe(0);
	});
});
