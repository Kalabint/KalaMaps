/**
 * The layers of the map in Pulse's Places card: the roads driven, the new ground's
 * outline, the places as dots and their names. MapLibre places the names itself.
 */
import type maplibregl from 'maplibre-gl';
import { turboHex } from './colormap';
import type { NewGround, PlaceKind, Road } from './pulsePlaces';

/** New ground sits at Turbo's hot end, the one place the map uses that scale. */
const NEW_COLOUR = turboHex(0.85);

export interface MapPlace {
	key: string;
	lon: number;
	lat: number;
	kind: PlaceKind;
	/** Undefined: nothing to call it, so the dot stands alone. */
	name?: string;
	guess: boolean;
}

export interface PlacesMapData {
	roads: readonly Road[];
	/** Most time first: the earlier a name, the surer it is shown. */
	places: readonly MapPlace[];
	ground: NewGround | null;
	/** The pressed place; the others fade. */
	picked: string | null;
}

/** A transparent square over each dot, so that no name lands on one. */
const BLANK = 'km-places-blank';
const SOURCES = ['pm-ground', 'pm-roads', 'pm-places', 'pm-names'] as const;
export const DOT_LAYERS = ['pm-dots', 'pm-names'];

const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({
	type: 'FeatureCollection',
	features
});

/** The style's own faces: its glyph server has no other. */
function fontsOf(map: maplibregl.Map): { plain: string[]; italic: string[] } {
	let plain: string[] | undefined;
	let italic: string[] | undefined;
	for (const l of map.getStyle().layers) {
		if (l.type !== 'symbol') continue;
		const font = l.layout?.['text-font'];
		if (!Array.isArray(font) || !font.every((f) => typeof f === 'string')) continue;
		if (font.some((f) => (f as string).includes('Italic'))) italic ??= font as string[];
		else plain ??= font as string[];
	}
	plain ??= ['Noto Sans Regular'];
	return { plain, italic: italic ?? plain };
}

export function addPlacesLayers(map: maplibregl.Map): void {
	const { plain, italic } = fontsOf(map);
	for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: collection([]) });
	map.addImage(BLANK, { width: 14, height: 14, data: new Uint8Array(14 * 14 * 4) });
	map.addLayer({
		id: 'pm-ground',
		type: 'line',
		source: 'pm-ground',
		paint: { 'line-color': NEW_COLOUR, 'line-width': 1.2 }
	});
	const round = {
		'line-cap': 'round',
		'line-join': 'round',
		'line-sort-key': ['get', 'n']
	} as maplibregl.LineLayerSpecification['layout'];
	map.addLayer({ id: 'pm-road-case', type: 'line', source: 'pm-roads', layout: round });
	map.addLayer({ id: 'pm-road', type: 'line', source: 'pm-roads', layout: round });
	map.addLayer({
		id: 'pm-dots',
		type: 'circle',
		source: 'pm-places',
		layout: { 'circle-sort-key': ['-', 0, ['get', 'rank']] },
		paint: {
			'circle-radius': ['case', ['==', ['get', 'kind'], 'other'], 4, 6],
			'circle-stroke-width': 2,
			'circle-opacity': ['case', ['get', 'off'], 0.3, 1],
			'circle-stroke-opacity': ['case', ['get', 'off'], 0.3, 1]
		}
	});
	map.addLayer({
		id: 'pm-names',
		type: 'symbol',
		source: 'pm-names',
		layout: {
			'text-field': ['get', 'name'],
			'text-font': ['case', ['get', 'guess'], ['literal', italic], ['literal', plain]],
			'text-size': 12,
			'text-variable-anchor': [
				'left',
				'right',
				'bottom',
				'top',
				'bottom-left',
				'bottom-right',
				'top-left',
				'top-right'
			],
			'text-radial-offset': 0.9,
			'text-justify': 'auto',
			'symbol-sort-key': ['get', 'rank']
		},
		paint: { 'text-halo-width': 1.8, 'text-opacity': ['case', ['get', 'off'], 0.3, 1] }
	});
	// The top symbol layer is placed first.
	map.addLayer({
		id: 'pm-room',
		type: 'symbol',
		source: 'pm-places',
		layout: { 'icon-image': BLANK, 'icon-allow-overlap': true }
	});
}

/**
 * `app` resolves a variable as the page shows it, `ground` as the base map's own
 * mode asks, which can differ.
 */
export function paintPlacesLayers(
	map: maplibregl.Map,
	app: (name: string) => string,
	ground: (name: string) => string
): void {
	map.setPaintProperty('pm-road-case', 'line-color', ground('--km-surface-deep'));
	map.setPaintProperty('pm-road', 'line-color', ground('--km-text-3'));
	map.setPaintProperty('pm-dots', 'circle-color', [
		'match',
		['get', 'kind'],
		'home',
		app('--km-place-home'),
		'work',
		app('--km-place-work'),
		app('--km-place-other')
	]);
	map.setPaintProperty('pm-dots', 'circle-stroke-color', ground('--km-text-strong'));
	map.setPaintProperty('pm-names', 'text-color', [
		'case',
		['has', 'ground'],
		NEW_COLOUR,
		ground('--km-text-strong')
	]);
	map.setPaintProperty('pm-names', 'text-halo-color', ground('--km-surface-sunk'));
}

export function setPlacesData(map: maplibregl.Map, d: PlacesMapData): void {
	const set = (id: (typeof SOURCES)[number], features: GeoJSON.Feature[]) =>
		(map.getSource(id) as maplibregl.GeoJSONSource).setData(collection(features));
	const narrow = map.getContainer().clientWidth < 400 ? 0.75 : 1;
	map.setPaintProperty('pm-road', 'line-width', ['*', narrow, ['get', 'w']]);
	map.setPaintProperty('pm-road-case', 'line-width', ['+', 2.5, ['*', narrow, ['get', 'w']]]);
	set(
		'pm-roads',
		d.roads.map((r) => ({
			type: 'Feature',
			properties: { n: r.n, w: r.w },
			geometry: { type: 'LineString', coordinates: r.points }
		}))
	);
	set(
		'pm-ground',
		d.ground
			? [
					{
						type: 'Feature',
						properties: {},
						geometry: { type: 'MultiPolygon', coordinates: d.ground.rings }
					}
				]
			: []
	);
	const places: GeoJSON.Feature[] = d.places.map((p, rank) => ({
		type: 'Feature',
		properties: {
			key: p.key,
			kind: p.kind,
			name: p.name ?? '',
			guess: p.guess,
			// Home and Work before the label of the new ground, the rest after it.
			rank: p.kind === 'other' ? rank + 1000 : rank,
			off: d.picked !== null && d.picked !== p.key
		},
		geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
	}));
	set('pm-places', places);
	set(
		'pm-names',
		d.ground
			? [
					...places,
					{
						type: 'Feature',
						properties: {
							ground: d.ground.title,
							name: d.ground.label,
							guess: false,
							rank: 999,
							off: false
						},
						geometry: { type: 'Point', coordinates: d.ground.at }
					}
				]
			: places
	);
}

/** The box round everything given, or null for nothing. */
export function boundsOf(
	points: Iterable<readonly number[]>
): [[number, number], [number, number]] | null {
	let w = Infinity,
		s = Infinity,
		e = -Infinity,
		n = -Infinity;
	for (const [lon, lat] of points) {
		w = Math.min(w, lon);
		e = Math.max(e, lon);
		s = Math.min(s, lat);
		n = Math.max(n, lat);
	}
	return w > e
		? null
		: [
				[w, s],
				[e, n]
			];
}
