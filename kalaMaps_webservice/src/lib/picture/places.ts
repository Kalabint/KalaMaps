/**
 * The place name at an end of a drive, read from the labels of the map's own
 * vector tiles (source `openmaptiles` of MAP_STYLE_URL, layer `place`): the
 * provider the map already draws from, asked only when "Place names" is on and
 * only for an end the user has not named.
 */
import { MVTLoader } from '@loaders.gl/mvt';
import { MAP_STYLE_URL } from '$lib/publicConfig';
import { metresBetween } from './track';

export interface LatLng {
	lat: number;
	lng: number;
}

export interface PlaceLabel extends LatLng {
	name: string;
	/** OpenMapTiles place class. */
	kind: string;
}

/** How far a label of each class reaches, metres: a bigger place is named from further out. */
const REACH_M: Record<string, number> = { suburb: 1200, village: 2000, town: 3500, city: 6000 };
/** Past this many reaches a label is no longer where the point is. */
const MAX_REACHES = 1.5;

/**
 * The label the point lies at: the nearest by its class's reach, so the village
 * someone is in wins over the big city some way off. null when none is near.
 */
export function nearestPlace(labels: readonly PlaceLabel[], at: LatLng): string | null {
	let best: string | null = null;
	let score = MAX_REACHES;
	for (const l of labels) {
		if (!Object.hasOwn(REACH_M, l.kind)) continue;
		const s =
			metresBetween({ ...l, ts: 0, speed: 0 }, { ...at, ts: 0, speed: 0 }) / REACH_M[l.kind];
		if (s <= score) {
			score = s;
			best = l.name;
		}
	}
	return best;
}

/** The first zoom whose labels include the suburbs. */
const ZOOM = 12;
/** Tiles within this of the point are read, metres. */
const SEARCH_M = 5000;
const TIMEOUT_MS = 8000;

/** The tiles that hold ground within `searchM` of `at`. */
export function tilesAround(
	at: LatLng,
	z: number,
	searchM: number = SEARCH_M
): { x: number; y: number; z: number }[] {
	const n = 2 ** z;
	const dLat = searchM / 111_195;
	const dLng = dLat / Math.max(0.1, Math.cos((at.lat * Math.PI) / 180));
	const col = (lng: number) => Math.floor(((lng + 180) / 360) * n);
	const row = (lat: number) => {
		const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
		return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n);
	};
	const out: { x: number; y: number; z: number }[] = [];
	for (let x = col(at.lng - dLng); x <= col(at.lng + dLng); x++)
		for (let y = row(at.lat + dLat); y <= row(at.lat - dLat); y++)
			out.push({ x: ((x % n) + n) % n, y, z });
	return out;
}

/** The place labels of one tile's bytes. */
export function labelsOf(
	data: ArrayBuffer,
	tile: { x: number; y: number; z: number }
): PlaceLabel[] {
	const parsed = MVTLoader.parseSync!(data, {
		mvt: { shape: 'geojson', coordinates: 'wgs84', tileIndex: tile, layers: ['place'] }
	}) as unknown;
	const features = (Array.isArray(parsed) ? parsed : []) as {
		geometry: { type: string; coordinates: number[] };
		properties: Record<string, unknown>;
	}[];
	return features.flatMap(({ geometry, properties }) => {
		const name = properties['name:latin'] || properties.name;
		if (geometry.type !== 'Point' || typeof name !== 'string') return [];
		const [lng, lat] = geometry.coordinates;
		return [{ name, kind: String(properties.class), lat, lng }];
	});
}

export async function get(url: string, signal: AbortSignal): Promise<Response> {
	const res = await fetch(url, { signal });
	if (!res.ok) throw new Error(`${url}: ${res.status}`);
	return res;
}

/** The tile URL template and its deepest zoom, from the style's own TileJSON. */
export async function tileSource(signal: AbortSignal): Promise<{ url: string; maxzoom: number }> {
	const style = await (await get(MAP_STYLE_URL, signal)).json();
	const tileJson = await (await get(style.sources.openmaptiles.url, signal)).json();
	return { url: tileJson.tiles[0], maxzoom: tileJson.maxzoom ?? ZOOM };
}

/**
 * The names at a drive's two ends. null when either has none or the map's server
 * gives no answer: half a route would read as a round trip.
 */
export async function lookupPlaces(
	ends: readonly [LatLng, LatLng],
	signal: AbortSignal,
	own: readonly (string | undefined)[] = []
): Promise<[string, string] | null> {
	if (own[0] && own[1]) return [own[0], own[1]];
	const ctl = new AbortController();
	const stop = () => ctl.abort();
	signal.addEventListener('abort', stop);
	const timer = setTimeout(stop, TIMEOUT_MS);
	try {
		const source = await tileSource(ctl.signal);
		const z = Math.min(ZOOM, source.maxzoom);
		const names = await Promise.all(
			ends.map(async (at, i) => {
				if (own[i]) return own[i];
				const labels = await Promise.all(
					tilesAround(at, z).map(async (t) => {
						const url = source.url
							.replace('{z}', String(t.z))
							.replace('{x}', String(t.x))
							.replace('{y}', String(t.y));
						return labelsOf(await (await get(url, ctl.signal)).arrayBuffer(), t);
					})
				);
				return nearestPlace(labels.flat(), at);
			})
		);
		const [a, b] = names;
		return a && b ? [a, b] : null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', stop);
	}
}
