import { describe, it, expect } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { StyleSpecification } from 'maplibre-gl';

import {
	addPlacesLayers,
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
		layers: [] as { id: string; paint?: Record<string, unknown> }[]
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
		getContainer: () => ({ clientWidth: width })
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

	it('places Home and Work before the new ground, the rest after it, and fades the unpressed', () => {
		const { map, data } = styleMap();
		addPlacesLayers(map);
		setPlacesData(map, {
			roads: [],
			places: [place('h', 'home'), place('o', 'other'), place('w', 'work')],
			ground: { rings: [], at: [8, 47], label: 'new, 1.0 km²', title: '2 km² ever' },
			picked: 'o'
		});
		const names = data.get('pm-names')!.features.map((f) => f.properties!);
		const byRank = [...names].sort((a, b) => a.rank - b.rank).map((p) => p.name);
		expect(byRank).toEqual(['h', 'w', 'new, 1.0 km²', 'o']);
		expect(names.filter((p) => p.off).map((p) => p.name)).toEqual(['h', 'w']);
		// The label is no place: no dot for it.
		expect(data.get('pm-places')!.features).toHaveLength(3);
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
