/**
 * A name for a found place, from the map's own vector tiles (source
 * `openmaptiles`): what stands there, else the street and house number, else the
 * locality. Asked only for the rows on screen; without tiles there is no
 * suggestion (docs/design/places.md).
 */
import { MVTLoader } from '@loaders.gl/mvt';
import { get, lookupPlaces, tileSource, tilesAround } from '$lib/picture/places';
import { NAME_MAX, type PlaceIcon } from '$lib/utils/places';
import { haversineM } from '$lib/utils/pulseRoutine';

export interface Suggestion {
	name: string;
	icon: PlaceIcon;
	/** A street, with its number where one is near. */
	address?: true;
}

export interface Poi {
	name: string;
	class: string;
	subclass: string;
	lat: number;
	lon: number;
}

export interface Street {
	name: string;
	/** Lines of [lon, lat]. */
	lines: [number, number][][];
}

export interface HouseNumber {
	number: string;
	lat: number;
	lon: number;
}

export interface Around {
	pois: Poi[];
	streets: Street[];
	numbers: HouseNumber[];
}

/** A point of interest names a spot from this far, metres, growing with its radius. */
const POI_MIN_M = 40;
const POI_MAX_M = 80;
/** The nearest named street is the address also of a house set back from it. */
const STREET_M = 150;
const NUMBER_M = 40;
/** How many names a row offers: the first and the alternatives. */
export const SUGGESTIONS_MAX = 4;

/** Things that stand about and give no spot its name. */
const NOISE = new Set([
	'parking',
	'bicycle_parking',
	'motorcycle_parking',
	'waste_basket',
	'recycling',
	'toilets',
	'drinking_water',
	'information',
	'bollard',
	'gate',
	'lift_gate',
	'cycle_barrier',
	'shelter',
	'atm',
	'bus',
	'playground',
	'picnic_site',
	'swimming_pool',
	'post_box',
	'parcel_locker',
	'charging_station',
	'artwork',
	'bbq',
	'bench',
	'table_tennis',
	'chess'
]);

/** OpenMapTiles classes that say what a stay there was for. */
const SHOPS = new Set([
	'shop',
	'grocery',
	'clothing_store',
	'bakery',
	'butcher',
	'alcohol_shop',
	'car',
	'bicycle'
]);
const SCHOOLS = new Set(['school', 'college']);
const SPORTS = new Set([
	'sports_centre',
	'pitch',
	'stadium',
	'gymnastics',
	'swimming',
	'ice_rink',
	'golf',
	'yoga',
	'athletics',
	'shooting',
	'running'
]);
/** One stops at these for long; a shop's neighbour does not outrank them. */
const DESTINATIONS = new Set(['grocery', 'hospital', 'lodging', 'railway', 'town_hall']);
/** Metres a lesser kind must be nearer by to come first. */
const RANK_M = 25;

export function iconOf(cls: string): PlaceIcon {
	if (SHOPS.has(cls)) return 'shopping';
	if (SCHOOLS.has(cls)) return 'school';
	if (SPORTS.has(cls)) return 'sports';
	return 'place';
}

const tierOf = (cls: string): number =>
	SCHOOLS.has(cls) || SPORTS.has(cls) || DESTINATIONS.has(cls) ? 0 : SHOPS.has(cls) ? 1 : 2;

const clip = (name: string): string => [...name.trim()].slice(0, NAME_MAX).join('').trim();

/** Metres from a point to a line of [lon, lat]. */
function toLine(lat: number, lon: number, line: readonly [number, number][]): number {
	const kx = 111_195 * Math.cos((lat * Math.PI) / 180);
	const xy = line.map(([x, y]) => [(x - lon) * kx, (y - lat) * 111_195]);
	let best = Infinity;
	for (let i = 1; i < xy.length; i++) {
		const [ax, ay] = xy[i - 1];
		const [dx, dy] = [xy[i][0] - ax, xy[i][1] - ay];
		const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
		best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
	}
	return best;
}

const nearest = <T>(of: readonly T[], m: (v: T) => number, within: number): T | undefined => {
	let best: T | undefined;
	let d = within;
	for (const v of of) {
		const at = m(v);
		if (at <= d) {
			best = v;
			d = at;
		}
	}
	return best;
};

/** The names the tiles give a spot, best first, the locality not among them. */
export function namesAt(
	around: Around,
	spot: { lat: number; lon: number; radiusM: number }
): Suggestion[] {
	const { lat, lon } = spot;
	const reach = Math.min(POI_MAX_M, Math.max(POI_MIN_M, spot.radiusM));
	const pois = around.pois
		.filter((p) => !NOISE.has(p.class) && !NOISE.has(p.subclass))
		.map((p) => ({ p, m: haversineM(lat, lon, p.lat, p.lon) }))
		.filter(({ m }) => m <= reach)
		.sort((a, b) => a.m + RANK_M * tierOf(a.p.class) - (b.m + RANK_M * tierOf(b.p.class)));
	const out: Suggestion[] = pois.map(({ p }) => ({ name: clip(p.name), icon: iconOf(p.class) }));

	const street = nearest(
		around.streets,
		(s) => Math.min(...s.lines.map((l) => toLine(lat, lon, l))),
		STREET_M
	);
	const address = street && {
		name: clip(
			[
				street.name,
				nearest(around.numbers, (n) => haversineM(lat, lon, n.lat, n.lon), NUMBER_M)?.number
			]
				.filter(Boolean)
				.join(' ')
		),
		icon: 'place' as const,
		address: true as const
	};
	const seen = new Set<string>();
	const unique = out.filter((s) => s.name && !seen.has(s.name) && !!seen.add(s.name));
	// The address stays among the alternatives, however many things stand there.
	return address
		? [...unique.slice(0, SUGGESTIONS_MAX - 1), address]
		: unique.slice(0, SUGGESTIONS_MAX);
}

/** A spot slept at is a dwelling: its street comes first, what stands near after. */
export const orderNames = (names: readonly Suggestion[], slept: boolean): Suggestion[] =>
	slept ? [...names].sort((a, b) => Number(!!b.address) - Number(!!a.address)) : [...names];

// ── Tiles ────────────────────────────────────────────────────────────────────

/** The zoom whose tiles carry every point of interest and house number. */
const ZOOM = 14;
const TIMEOUT_MS = 8000;

interface Feature {
	geometry: { type: string; coordinates: unknown };
	properties: Record<string, unknown>;
}

/** The points of interest, named streets and house numbers of one tile's bytes. */
export function aroundOf(data: ArrayBuffer, tile: { x: number; y: number; z: number }): Around {
	const layer = (name: string): Feature[] => {
		const parsed = MVTLoader.parseSync!(data, {
			mvt: { shape: 'geojson', coordinates: 'wgs84', tileIndex: tile, layers: [name] }
		}) as unknown;
		return Array.isArray(parsed) ? (parsed as Feature[]) : [];
	};
	const name = (p: Record<string, unknown>) => String(p['name:latin'] || p.name || '');
	/** The tiles gather features of equal attributes into one geometry. */
	const points = (g: Feature['geometry']): [number, number][] =>
		g.type === 'Point'
			? [g.coordinates as [number, number]]
			: g.type === 'MultiPoint'
				? (g.coordinates as [number, number][])
				: [];
	return {
		pois: layer('poi').flatMap(({ geometry, properties }) =>
			name(properties)
				? points(geometry).map(([lon, lat]) => ({
						name: name(properties),
						class: String(properties.class),
						subclass: String(properties.subclass),
						lat,
						lon
					}))
				: []
		),
		streets: layer('transportation_name').flatMap(({ geometry, properties }) => {
			// A tile may give a named road as a point too: only its lines say where it runs.
			const lines = (
				geometry.type === 'LineString'
					? [geometry.coordinates]
					: geometry.type === 'MultiLineString'
						? geometry.coordinates
						: []
			) as [number, number][][];
			// A footpath's or a route's name is no address.
			return lines.length &&
				name(properties) &&
				properties.class !== 'path' &&
				properties.class !== 'track'
				? [{ name: name(properties), lines }]
				: [];
		}),
		numbers: layer('housenumber').flatMap(({ geometry, properties }) =>
			points(geometry).map(([lon, lat]) => ({
				number: String(properties.housenumber),
				lat,
				lon
			}))
		)
	};
}

/** Parsed tiles kept at most; a town's holds thousands of features. */
const TILES_MAX = 48;
/** Tiles read or being read, by URL; a failed one is asked for again. */
const tiles = new Map<string, Promise<Around>>();
let source: Promise<{ url: string }> | null = null;

function tileAt(url: string, t: { x: number; y: number; z: number }): Promise<Around> {
	const at = url
		.replace('{z}', String(t.z))
		.replace('{x}', String(t.x))
		.replace('{y}', String(t.y));
	let held = tiles.get(at);
	if (!held) {
		held = get(at, AbortSignal.timeout(TIMEOUT_MS))
			.then((r) => r.arrayBuffer())
			.then((b) => aroundOf(b, t));
		held.catch(() => tiles.delete(at));
	}
	// The last used go to the end; the first are the ones to drop.
	tiles.delete(at);
	tiles.set(at, held);
	for (const old of tiles.keys()) {
		if (tiles.size <= TILES_MAX) break;
		tiles.delete(old);
	}
	return held;
}

/**
 * The names a spot may have, best first; empty when the map's server gives no
 * answer or knows nothing there.
 */
export async function suggestNames(spot: {
	lat: number;
	lon: number;
	radiusM: number;
}): Promise<Suggestion[]> {
	const at = { lat: spot.lat, lng: spot.lon };
	try {
		source ??= tileSource(AbortSignal.timeout(TIMEOUT_MS));
		source.catch(() => (source = null));
		const { url } = await source;
		const read = await Promise.all(tilesAround(at, ZOOM, STREET_M).map((t) => tileAt(url, t)));
		const found = namesAt(
			{
				pois: read.flatMap((r) => r.pois),
				streets: read.flatMap((r) => r.streets),
				numbers: read.flatMap((r) => r.numbers)
			},
			spot
		);
		// The locality is wider tiles of its own: asked only where nothing nearer has a name.
		if (found.length) return found;
		const town = (await lookupPlaces([at, at], new AbortController().signal))?.[0];
		return town ? [{ name: clip(town), icon: 'place' }] : [];
	} catch {
		return [];
	}
}
