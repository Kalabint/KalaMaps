/**
 * The layers of the map in Pulse's Places card: the roads driven, the new ground's
 * outline, the places as dots and their names. MapLibre places the names itself.
 */
import type * as maplibregl from 'maplibre-gl';
import { turboHex } from './colormap';
import type { NewGround, PlaceKind, Road } from './pulsePlaces';
import {
	ANCHORS,
	anchorsFor,
	labelSpot,
	NAME_PX,
	type Anchor,
	type Box,
	type RoadSample
} from './placesNames';

/** The outline of new ground sits at Turbo's hot end, the one place the map uses that scale. */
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

/** The sample spacing along a road, px. */
const SAMPLE_PX = 6;

/** A transparent square over each dot, so that no name lands on one. */
const BLANK = 'km-places-blank';
const SOURCES = ['pm-ground', 'pm-roads', 'pm-places', 'pm-names'] as const;
/** The match value of the new ground's label; no place has this key. */
const GROUND = 'ground';
export const DOT_LAYERS = ['pm-dots', 'pm-names'];

const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({
	type: 'FeatureCollection',
	features
});

/** Anchors with their offsets, as text-variable-anchor-offset takes them. */
function offsets(anchors: readonly Anchor[]) {
	return [
		'literal',
		anchors.flatMap((a) => [a, [...ANCHORS.find(([b]) => b === a)![1]]])
	] as unknown as maplibregl.ExpressionSpecification;
}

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
			'text-size': NAME_PX,
			// One line, as the room for it is reckoned.
			'text-max-width': 40,
			'text-variable-anchor-offset': offsets(ANCHORS.map(([a]) => a)),
			'text-justify': 'auto',
			'symbol-sort-key': ['get', 'rank']
		},
		paint: {
			'text-halo-width': NAME_PX / 4,
			'text-opacity': ['case', ['get', 'off'], 0.3, 1]
		}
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
		ground('--km-place-new'),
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
			rank,
			off: d.picked !== null && d.picked !== p.key
		},
		geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
	}));
	set('pm-places', places);
}

let measure: OffscreenCanvasRenderingContext2D | null | undefined;

/** Drawn width of a name, px; the map's face is about as wide as the system's. */
function widthOf(text: string): number {
	if (measure === undefined)
		measure =
			typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d');
	if (measure) measure.font = `${NAME_PX}px "Noto Sans", sans-serif`;
	return (measure?.measureText(text).width ?? text.length * NAME_PX * 0.55) + 4;
}

/** The roads as points on the screen, those on the map. */
function samplesOf(map: maplibregl.Map, roads: readonly Road[], size: { w: number; h: number }) {
	const narrow = size.w < 400 ? 0.75 : 1;
	const out: RoadSample[] = [];
	for (const r of roads) {
		let last: { x: number; y: number } | null = null;
		for (const point of r.points) {
			const { x, y } = map.project(point);
			const n = last ? Math.ceil(Math.hypot(x - last.x, y - last.y) / SAMPLE_PX) : 1;
			// A stretch far off the map needs no points.
			if (n > 2000) last = null;
			for (let t = 1; t <= (last ? n : 1); t++) {
				const sx = last ? last.x + ((x - last.x) * t) / n : x;
				const sy = last ? last.y + ((y - last.y) * t) / n : y;
				if (sx >= 0 && sy >= 0 && sx <= size.w && sy <= size.h)
					out.push({ x: sx, y: sy, w: r.w * narrow });
			}
			last = { x, y };
		}
	}
	return out;
}

/** The map's buttons, scale and credit, in the container's px. */
function controlsOf(el: HTMLElement): Box[] {
	const base = el.getBoundingClientRect?.();
	if (!base) return [];
	return [...el.querySelectorAll('.maplibregl-ctrl')].map((c) => {
		const r = c.getBoundingClientRect();
		return {
			x0: r.left - base.left,
			y0: r.top - base.top,
			x1: r.right - base.left,
			y1: r.bottom - base.top
		};
	});
}

/**
 * The names and the new ground's label for the camera as it stands: again after
 * every move. False where the label has no room.
 */
export function arrangeNames(map: maplibregl.Map, d: PlacesMapData): boolean {
	const el = map.getContainer();
	const size = { w: el.clientWidth, h: el.clientHeight };
	const roads = samplesOf(map, d.roads, size);
	const blocked = controlsOf(el);
	const dots = d.places.map((p) => map.project([p.lon, p.lat]));
	const sides: unknown[] = [];
	const names: GeoJSON.Feature[] = d.places.map((p, rank) => {
		const anchors = p.name
			? anchorsFor({ ...dots[rank], width: widthOf(p.name) }, size, roads, blocked)
			: [];
		if (anchors.length) sides.push(p.key, offsets(anchors));
		return {
			type: 'Feature',
			properties: {
				key: p.key,
				// Without a side on the map the name would be cut.
				name: anchors.length ? p.name! : '',
				guess: p.guess,
				rank,
				off: d.picked !== null && d.picked !== p.key
			},
			geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
		};
	});
	let spot: { x: number; y: number } | null = null;
	if (d.ground) {
		const outlines = d.ground.rings.map((polygon) => {
			const at = polygon[0].map((c) => map.project([c[0], c[1]]));
			return {
				x0: Math.min(...at.map((q) => q.x)),
				y0: Math.min(...at.map((q) => q.y)),
				x1: Math.max(...at.map((q) => q.x)),
				y1: Math.max(...at.map((q) => q.y))
			};
		});
		spot = labelSpot(outlines, widthOf(d.ground.label), size, roads, dots, blocked);
	}
	if (d.ground && spot) {
		const at = map.unproject([spot.x, spot.y]);
		sides.push(GROUND, ['literal', ['center', [0, 0]]]);
		names.push({
			type: 'Feature',
			properties: {
				key: '',
				match: GROUND,
				ground: d.ground.title,
				name: d.ground.label,
				guess: false,
				// Placed first: its spot is picked, the names have other sides.
				rank: -1,
				off: false
			},
			geometry: { type: 'Point', coordinates: [at.lng, at.lat] }
		});
	}
	const all = offsets(ANCHORS.map(([a]) => a));
	map.setLayoutProperty(
		'pm-names',
		'text-variable-anchor-offset',
		sides.length
			? ([
					'match',
					['coalesce', ['get', 'match'], ['get', 'key']],
					...sides,
					all
				] as unknown as maplibregl.ExpressionSpecification)
			: all
	);
	(map.getSource('pm-names') as maplibregl.GeoJSONSource).setData(collection(names));
	return !d.ground || spot !== null;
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
