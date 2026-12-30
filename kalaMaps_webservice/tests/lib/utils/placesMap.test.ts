import { describe, it, expect } from 'vitest';
import {
	createPropertyExpression,
	validateStyleMin,
	latest
} from '@maplibre/maplibre-gl-style-spec';
import type { StyleSpecification } from 'maplibre-gl';

import {
	addPlacesLayers,
	arrangeNames,
	boundsOf,
	paintPlacesLayers,
	setPlacesData,
	type MapPlace
} from '$lib/utils/placesMap';

/** Keeps what the module adds as a style, to hold it against MapLibre's own rules. */
function styleMap(width = 800) {
	const style = {
		version: 8 as const,
		glyphs: 'http://h/{fontstack}/{range}.pbf',
		sources: {} as Record<string, unknown>,
		layers: [] as {
			id: string;
			paint?: Record<string, unknown>;
			layout?: Record<string, unknown>;
		}[]
	};
	const data = new Map<string, GeoJSON.FeatureCollection>();
	const map = {
		getStyle: () => ({
			layers: [
				{ id: 'a', type: 'symbol', layout: { 'text-font': ['Sans Italic'] } },
				{ id: 'b', type: 'symbol', layout: { 'text-font': ['Sans Regular'] } }
			]
		}),
		addSource: (id: string, s: unknown) => (style.sources[id] = s),
		addImage: () => {},
		addLayer: (l: { id: string }) => style.layers.push(structuredClone(l)),
		setPaintProperty: (id: string, k: string, v: unknown) => {
			const l = style.layers.find((q) => q.id === id)!;
			(l.paint ??= {})[k] = v;
		},
		getSource: (id: string) => ({
			setData: (d: GeoJSON.FeatureCollection) => data.set(id, d)
		}),
		setLayoutProperty: (id: string, k: string, v: unknown) => {
			const l = style.layers.find((q) => q.id === id)!;
			(l.layout ??= {})[k] = v;
		},
		getContainer: () => ({ clientWidth: width, clientHeight: 400 }),
		// 10,000 px per degree, 8 E 47 N in the middle.
		project: ([lon, lat]: [number, number]) => ({
			x: width / 2 + (lon - 8) * 10_000,
			y: 200 - (lat - 47) * 10_000
		}),
		unproject: ([x, y]: [number, number]) => ({
			lng: 8 + (x - width / 2) / 10_000,
			lat: 47 - (y - 200) / 10_000
		})
	};
	return { map: map as never, style, data };
}

const place = (key: string, kind: MapPlace['kind']): MapPlace => ({
	key,
	kind,
	lat: 47,
	lon: 8,
	name: key,
	guess: false
});

describe('the layers of the places map', () => {
	it('are valid MapLibre, also once painted and filled', () => {
		const { map, style } = styleMap();
		addPlacesLayers(map);
		const colour = () => 'rgb(1, 2, 3)';
		paintPlacesLayers(map, colour, colour);
		setPlacesData(map, { roads: [], places: [], ground: null, picked: null });
		expect(validateStyleMin(style as unknown as StyleSpecification)).toEqual([]);
		// The names use the style's own faces, the italic one for a guess.
		expect(JSON.stringify(style.layers)).toContain(
			'["literal",["Sans Italic"]],["literal",["Sans Regular"]]'
		);
	});

	/** The side MapLibre tries first for a feature, as its own expression engine reads it. */
	const firstSide = (style: ReturnType<typeof styleMap>['style'], key: string) => {
		const value = style.layers.find((l) => l.id === 'pm-names')!.layout![
			'text-variable-anchor-offset'
		];
		const got = createPropertyExpression(
			value,
			'text-variable-anchor-offset',
			latest.layout_symbol['text-variable-anchor-offset'] as never
		);
		if (got.result !== 'success') throw new Error('bad expression');
		const sides = got.value.evaluate({ zoom: 12 }, {
			type: 'Point',
			properties: { key }
		} as never) as unknown as { values: unknown[] };
		return sides.values[0];
	};

	it('places the new ground first, keeps names on the map and off the road', () => {
		const { map, style, data } = styleMap();
		addPlacesLayers(map);
		const cell = 0.001;
		const d = {
			// East of the first dot, where its name would go first.
			roads: [
				{
					n: 3,
					w: 5,
					points: [
						[8, 47],
						[8.01, 47]
					] as [number, number][]
				}
			],
			places: [place('h', 'home'), { ...place('far', 'other'), lon: 9 }],
			ground: {
				rings: [
					[
						[
							[7.99, 47.01],
							[7.99 + cell, 47.01],
							[7.99, 47.01 + cell]
						]
					]
				],
				at: [8, 47] as [number, number],
				label: 'new, 1.0 km²',
				title: '2 km² ever'
			},
			picked: 'h'
		};
		setPlacesData(map, d);
		expect(arrangeNames(map, d)).toBe(true);
		const names = data.get('pm-names')!.features.map((f) => f.properties!);
		expect(names.map((p) => [p.name, p.rank, p.off])).toEqual([
			['h', 0, false],
			// Off the map: no name to cut.
			['', 1, true],
			['new, 1.0 km²', -1, false]
		]);
		expect(firstSide(style, 'h')).toBe('right');
		expect(validateStyleMin(style as unknown as StyleSpecification)).toEqual([]);
		expect(data.get('pm-places')!.features).toHaveLength(2);
	});

	it('leaves the label out where the map has no room, and says so', () => {
		const { map, data } = styleMap();
		addPlacesLayers(map);
		const d = {
			roads: [],
			places: [],
			// Beyond the map's edge.
			ground: {
				rings: [
					[
						[
							[9, 47],
							[9.001, 47],
							[9, 47.001]
						]
					]
				],
				at: [9, 47] as [number, number],
				label: 'new, 1.0 km²',
				title: '2 km² ever'
			},
			picked: null
		};
		expect(arrangeNames(map, d)).toBe(false);
		expect(data.get('pm-names')!.features).toEqual([]);
	});

	it('boxes what it is given, or nothing', () => {
		expect(boundsOf([])).toBeNull();
		expect(
			boundsOf([
				[8, 47],
				[7, 48]
			])
		).toEqual([
			[7, 47],
			[8, 48]
		]);
	});
});
