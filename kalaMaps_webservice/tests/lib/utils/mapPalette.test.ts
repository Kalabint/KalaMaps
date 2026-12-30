import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LayerSpecification, Map, StyleSpecification } from 'maplibre-gl';
import {
	applyPalette,
	darken,
	darkLayout,
	darkPaint,
	darkStyle,
	mountMapPalette,
	parseColour,
	placeDot,
	PLACE_DOT
} from '$lib/utils/mapPalette';
import { applyMapLook, applyTheme } from '$lib/theme';

const water: LayerSpecification = {
	id: 'water',
	type: 'fill',
	source: 's',
	paint: { 'fill-color': 'rgb(158,189,255)' }
};
const road: LayerSpecification = {
	id: 'road_motorway',
	type: 'line',
	source: 's',
	paint: {
		'line-color': ['interpolate', ['linear'], ['zoom'], 5, 'hsl(26,87%,62%)', 6, '#fc8'],
		'line-width': 3
	}
};
const residential: LayerSpecification = {
	id: 'landuse_residential',
	type: 'fill',
	source: 's',
	paint: {
		'fill-color': {
			stops: [
				[9, 'hsla(0,3%,85%,0.84)'],
				[12, 'hsla(35,57%,88%,0.49)']
			]
		} as never
	}
};
const poi: LayerSpecification = {
	id: 'poi_r1',
	type: 'symbol',
	source: 's',
	layout: { 'icon-image': ['to-string', ['get', 'class']] },
	paint: { 'text-color': '#666' }
};
const village: LayerSpecification = {
	id: 'label_village',
	type: 'symbol',
	source: 's',
	layout: { 'icon-image': ['step', ['zoom'], 'circle_11_black', 10, ''], 'icon-size': 0.2 },
	paint: { 'text-color': '#000' }
};
const layers = [water, road, residential, poi, village];
const style = { version: 8, sources: {}, layers } as StyleSpecification;

describe('parseColour', () => {
	it('reads the forms the style uses and nothing else', () => {
		expect(parseColour('#fc8')).toEqual([255, 204, 136, 1]);
		expect(parseColour('rgba(1, 2, 3, 0.5)')).toEqual([1, 2, 3, 0.5]);
		expect(parseColour('hsl(0,0%,100%)')).toEqual([255, 255, 255, 1]);
		for (const s of ['get', 'class', 'zoom', 'exponential']) expect(parseColour(s)).toBeNull();
	});
});

describe('darkPaint', () => {
	it('replaces every colour inside an expression and keeps the rest of it', () => {
		expect(darkPaint(road)['line-color']).toEqual([
			'interpolate',
			['linear'],
			['zoom'],
			5,
			'rgba(122, 106, 82, 1)',
			6,
			'rgba(122, 106, 82, 1)'
		]);
		expect(darkPaint(road)).not.toHaveProperty('line-width');
	});

	it("keeps the style's transparency at each stop", () => {
		expect(darkPaint(residential)['fill-color']).toEqual({
			stops: [
				[9, 'rgba(38, 40, 44, 0.84)'],
				[12, 'rgba(38, 40, 44, 0.49)']
			]
		});
	});

	it('dims images and leaves the pure input alone', () => {
		const before = structuredClone(style);
		expect(darkPaint(poi)['icon-opacity']).toBeLessThan(1);
		darkStyle(style);
		expect(style).toEqual(before);
	});

	it('turns the lightness of a layer it does not know', () => {
		const [r, g, b, a] = darken([255, 255, 255, 0.4]);
		expect([r, g, b, a]).toEqual([34, 34, 34, 0.4]);
		expect(darken([0, 0, 0, 1])[0]).toBeGreaterThan(150);
	});
});

describe('the place dot', () => {
	it('is named in place of the black one, and not dimmed', () => {
		expect(darkLayout(village)).toEqual({
			'icon-image': ['step', ['zoom'], PLACE_DOT, 10, '']
		});
		expect(darkPaint(village)).not.toHaveProperty('icon-opacity');
		expect(darkLayout(poi)).toEqual({});
		const dark = darkStyle(style).layers[4] as { layout: Record<string, unknown> };
		expect(dark.layout['icon-size']).toBe(0.2);
		expect(JSON.stringify(dark.layout['icon-image'])).toContain(PLACE_DOT);
	});

	it('is a light disc: opaque in the middle, clear in the corners', () => {
		const { width, data } = placeDot();
		const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
		expect(alpha(width / 2, width / 2)).toBe(255);
		expect(alpha(0, 0)).toBe(0);
		expect(data[0]).toBeGreaterThan(150);
	});
});

describe('applyPalette', () => {
	it("paints the style's own layers and puts them back exactly", () => {
		const paint: Record<string, unknown> = {};
		const layout: Record<string, unknown> = {};
		const map = {
			setLayoutProperty: (id: string, k: string, v: unknown) => (layout[`${id}.${k}`] = v),
			getLayer: (id: string) => (id === 'road_motorway' ? undefined : {}),
			setPaintProperty: (id: string, k: string, v: unknown) => (paint[`${id}.${k}`] = v)
		} as unknown as Map;
		applyPalette(map, layers, true);
		expect(paint['water.fill-color']).toBe('rgba(23, 44, 66, 1)');
		expect(Object.keys(paint).some((k) => k.startsWith('road_motorway'))).toBe(false);
		expect(JSON.stringify(layout['label_village.icon-image'])).toContain(PLACE_DOT);
		applyPalette(map, layers, false);
		expect(layout['label_village.icon-image']).toEqual(village.layout!['icon-image']);
		expect(paint['water.fill-color']).toBe('rgb(158,189,255)');
		// The style sets no icon opacity: undefined removes ours.
		expect(paint).toHaveProperty(['poi_r1.icon-opacity'], undefined);
	});
});

describe('mountMapPalette', () => {
	afterEach(() => {
		delete document.documentElement.dataset.theme;
		delete document.documentElement.dataset.map;
	});

	function fake() {
		const handlers: Record<string, () => void> = {};
		const container = document.createElement('div');
		let given: StyleSpecification | undefined;
		const map = {
			getContainer: () => container,
			getLayer: () => ({}),
			setPaintProperty: vi.fn(),
			setLayoutProperty: vi.fn(),
			setMissingStyleImageResolver: vi.fn(),
			on: (ev: string, f: () => void) => (handlers[ev] = f),
			once: (ev: string, f: () => void) => (handlers[ev] = f),
			setStyle: (_: string, o: { transformStyle: (p: undefined, n: unknown) => unknown }) => {
				given = o.transformStyle(undefined, style) as StyleSpecification;
				handlers['style.load']();
			}
		};
		mountMapPalette(map as unknown as Map, 'https://tiles.invalid/style');
		const colour = () => (given!.layers[0].paint as Record<string, unknown>)['fill-color'];
		return { map, container, handlers, colour, given: () => given! };
	}
	const observed = () => new Promise((r) => setTimeout(r));

	it('gives a dark map its dark style at once, with nothing painted after', () => {
		applyTheme('dark');
		const f = fake();
		expect(f.colour()).toBe('rgba(23, 44, 66, 1)');
		expect(f.container.classList.contains('km-map-dark')).toBe(true);
		expect(f.map.setPaintProperty).not.toHaveBeenCalled();
		f.handlers.remove();
	});

	it('keeps the map flat, whatever the style of the host says', () => {
		applyTheme('dark');
		const f = fake();
		expect(f.given().projection).toEqual({ type: 'mercator' });
		f.handlers.remove();
	});

	it('leaves a bright map its style, turns it with the preference until removed', async () => {
		applyTheme('bright');
		const f = fake();
		expect(f.colour()).toBe('rgb(158,189,255)');
		expect(f.container.classList.contains('km-map-dark')).toBe(false);

		applyMapLook('dark');
		await observed();
		expect(f.map.setPaintProperty).toHaveBeenCalledWith(
			'water',
			'fill-color',
			'rgba(23, 44, 66, 1)'
		);
		applyMapLook('app');
		await observed();
		expect(f.map.setPaintProperty).toHaveBeenCalledWith('poi_r1', 'icon-opacity', undefined);

		f.handlers.remove();
		f.map.setPaintProperty.mockClear();
		applyTheme('dark');
		await observed();
		expect(f.map.setPaintProperty).not.toHaveBeenCalled();
	});
});
