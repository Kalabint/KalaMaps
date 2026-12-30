/**
 * Forward geocoding for the map's address search: the query put to the public
 * Nominatim, its answers read down to what a result row and the camera need,
 * and the rules that keep the request rate inside Nominatim's usage policy.
 *
 * No DOM and no map in here — addressSearchControl.ts drives it, and the tests
 * drive it directly (tests/lib/utils/addressSearch.test.ts).
 *
 * The policy this has to respect: at most one request per second, an answer asked
 * for once and kept, no autocomplete (a text goes out only when the user submits
 * it, never while it is typed), and nothing sent but that text. The
 * identifying Referer comes from the browser and must not be interfered with; a
 * User-Agent cannot be set from a browser at all. The typed text does leave the
 * machine, which is the accepted trade for not carrying a local index.
 */

/** Below this the search does not go out: a shorter text reads as noise. */
export const MIN_QUERY_CHARS = 3;

/** Nominatim allows one request per second. */
const MIN_REQUEST_GAP_MS = 1000;

const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';

/** Rows asked for. Five fills the panel without covering much map. */
const RESULT_LIMIT = 5;

/** Answers kept. Past this the cache starts over rather than grow. */
const CACHE_MAX = 40;

/** A place with no footprint of its own is framed as a box this wide, in
 *  degrees; the fit's padding and zoom ceiling turn that into a street zoom. */
const POINT_BOX_DEG = 0.005;

type Json = Record<string, unknown>;

/** One answer from Nominatim. */
export interface Place {
	/** Nominatim's display_name, cut to the two parts that say where it is. */
	name: string;
	/** The whole display_name, for the row's title. */
	fullName: string;
	/** Nominatim's bounding box as [[west, south], [east, north]], or null. */
	box: [[number, number], [number, number]] | null;
	/** The feature's own centre as [lng, lat], or null. */
	centre: [number, number] | null;
}

/** The one shape of a query: trimmed, single-spaced and lower-cased, so "London"
 *  and " london " are one query and one cached answer, not two. */
export function queryKey(text: string): string {
	return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The request for `text`. Only the text and the shape of the answer are sent. */
export function nominatimUrl(text: string): string {
	const query = new URLSearchParams({ q: text, format: 'geojson', limit: String(RESULT_LIMIT) });
	return `${NOMINATIM_SEARCH}?${query.toString()}`;
}

function object(value: unknown): Json | null {
	return typeof value === 'object' && value !== null ? (value as Json) : null;
}

function pair(value: unknown): [number, number] | null {
	if (!Array.isArray(value) || value.length < 2) return null;
	const [a, b] = value;
	return typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)
		? [a, b]
		: null;
}

/** Nominatim's feature box, west south east north. */
function bboxOf(feature: Json): [[number, number], [number, number]] | null {
	const raw = feature.bbox ?? object(feature.properties)?.bbox;
	if (!Array.isArray(raw) || raw.length !== 4) return null;
	if (!raw.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
	const [w, s, e, n] = raw as [number, number, number, number];
	return [
		[w, s],
		[e, n]
	];
}

/** The feature's own point. Nominatim sends it as the geometry and again as the
 *  feature's centre; either reads, and a place with neither cannot be framed. */
function centreOf(feature: Json): [number, number] | null {
	const geometry = object(feature.geometry);
	if (geometry?.type === 'Point') return pair(geometry.coordinates);
	return pair(feature.center);
}

/** Nominatim's display_name runs on to the postcode, the county and the country;
 *  a row keeps the two leading parts, the thing itself and where it is. The whole
 *  name rides along in `fullName` for the row's title. */
export function shortName(displayName: string): string {
	return displayName
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean)
		.slice(0, 2)
		.join(', ');
}

/** Nominatim's GeoJSON FeatureCollection read into places. Anything else — an
 *  error body, an empty answer, a truncated one — reads as no places. */
export function parsePlaces(json: unknown): Place[] {
	const features = object(json)?.features;
	if (!Array.isArray(features)) return [];
	const places: Place[] = [];
	for (const raw of features) {
		const feature = object(raw);
		if (!feature) continue;
		const displayName = object(feature.properties)?.display_name;
		if (typeof displayName !== 'string' || !displayName) continue;
		places.push({
			name: shortName(displayName),
			fullName: displayName,
			box: bboxOf(feature),
			centre: centreOf(feature)
		});
	}
	return places;
}

/**
 * What the camera frames for `place`: its own box, or a small box round its
 * centre where it has none. Null when it has neither.
 */
export function placeBounds(place: Place): [[number, number], [number, number]] | null {
	if (place.box) return place.box;
	if (!place.centre) return null;
	const [lng, lat] = place.centre;
	return [
		[lng - POINT_BOX_DEG, lat - POINT_BOX_DEG],
		[lng + POINT_BOX_DEG, lat + POINT_BOX_DEG]
	];
}

export interface AddressSearcher {
	/**
	 * The places for `text`, asked for when the user submits it. A query too short
	 * answers with none and sends nothing; one already asked comes from memory
	 * without a second request. A request waits out the second after the one
	 * before it, so answers may land after a later submit: the caller decides
	 * which is the current one. Rejects when the request itself fails, which is
	 * not the same as finding nothing.
	 */
	search(text: string): Promise<Place[]>;
}

/** A searcher over one in-memory cache. `fetchImpl` is a parameter so a test can
 *  hand it its own; in the app it is the page's own fetch. */
export function createAddressSearch(fetchImpl: typeof fetch = globalThis.fetch): AddressSearcher {
	// The answers on their way as well, so a second submit sends nothing.
	const cache = new Map<string, Promise<Place[]>>();
	let freeAtMs = 0;

	const ask = async (text: string): Promise<Place[]> => {
		const wait = Math.max(0, freeAtMs - Date.now());
		freeAtMs = Date.now() + wait + MIN_REQUEST_GAP_MS;
		if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
		const answer = await fetchImpl(nominatimUrl(text));
		if (!answer.ok) throw new Error(`Nominatim answered ${answer.status}`);
		return parsePlaces(await answer.json());
	};

	return {
		search(raw: string): Promise<Place[]> {
			const text = queryKey(raw);
			if (text.length < MIN_QUERY_CHARS) return Promise.resolve([]);
			const remembered = cache.get(text);
			if (remembered) return remembered;
			if (cache.size >= CACHE_MAX) cache.clear();
			const asked = ask(text);
			cache.set(text, asked);
			// A failure is not an answer: the next submit asks again.
			asked.catch(() => cache.delete(text));
			return asked;
		}
	};
}
