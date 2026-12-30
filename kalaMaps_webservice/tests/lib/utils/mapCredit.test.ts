import { describe, expect, it, vi } from 'vitest';
import type { Map, StyleSpecification } from 'maplibre-gl';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { mountMapPalette } from '$lib/utils/mapPalette';
import { MAP_ATTRIBUTION } from '$lib/publicConfig';

const HOSTILE = vi.hoisted(() => '<img src=x onerror=alert(1)>');

// What the map host's TileJSON answers, in place of the request the library makes.
vi.mock('maplibre-gl/src/util/ajax', async (original) => ({
	...(await original<object>()),
	getJSON: (_: unknown, done: (err: null, json: object) => void) =>
		done(null, { tiles: ['https://tiles.invalid/t'], attribution: HOSTILE })
}));

// The library's own file, by a path the type check does not follow into it.
const [load] = Object.values(
	import.meta.glob<{
		loadTileJson: (
			source: object,
			requests: object,
			done: (err: Error | null, tileJson?: { attribution?: string }) => void
		) => void;
	}>('/node_modules/maplibre-gl/src/source/load_tilejson.ts')
);

const corners = [
	[8, 47],
	[9, 47],
	[9, 46],
	[8, 46]
];

const hostile = {
	version: 8,
	sources: {
		openmaptiles: { type: 'vector', url: 'https://tiles.invalid/planet', attribution: HOSTILE },
		relief: { type: 'raster', tiles: ['https://tiles.invalid/{z}/{x}/{y}.png'] },
		terrain: { type: 'raster-dem', url: 'https://tiles.invalid/dem', attribution: HOSTILE },
		marks: {
			type: 'geojson',
			data: { type: 'FeatureCollection', features: [] },
			attribution: HOSTILE
		},
		photo: { type: 'image', url: 'https://tiles.invalid/a.png', coordinates: corners }
	},
	layers: []
} as unknown as StyleSpecification;

/** The style as the map gets it from mountMapPalette. */
function mounted(): StyleSpecification {
	let given: StyleSpecification | undefined;
	let removed = () => {};
	const map = {
		getContainer: () => document.createElement('div'),
		on: () => {},
		once: (_: string, f: () => void) => (removed = f),
		setStyle: (_: string, o: { transformStyle: (p: undefined, n: unknown) => unknown }) => {
			given = o.transformStyle(undefined, hostile) as StyleSpecification;
		}
	};
	mountMapPalette(map as unknown as Map, 'https://tiles.invalid/style');
	removed();
	return given!;
}

describe('the credit of the map', () => {
	it('takes no attribution from the style, and leaves it a valid one', () => {
		const style = mounted();
		expect(JSON.stringify(style)).not.toContain('onerror');
		expect(validateStyleMin(style)).toEqual([]);
	});

	it('keeps ours over what a TileJSON says, by the library rule', async () => {
		const { loadTileJson } = await load();
		const { sources } = mounted();
		const shown = (id: string) =>
			new Promise((resolve, reject) => {
				loadTileJson(
					sources[id],
					{ transformRequest: (url: string) => ({ url }) },
					(err, tileJson) => (err ? reject(err) : resolve(tileJson!.attribution))
				);
			});

		expect(await shown('openmaptiles')).toBe(MAP_ATTRIBUTION);
		expect(await shown('terrain')).toBe('');
		expect(await shown('relief')).toBe('');
	});
});
