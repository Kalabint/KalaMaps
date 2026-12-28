/**
 * The user's named places. Which place a point is in is decided here alone, for
 * the browser and the server.
 */
import { haversineM, PLACE_RADIUS_M } from './pulseRoutine';

/** Stored key to Material icon name. */
export const PLACE_ICONS = {
	home: 'home',
	work: 'work',
	school: 'school',
	shopping: 'shopping_cart',
	sports: 'sports',
	family: 'family_restroom',
	place: 'place'
} as const;

/** The name an icon fills into an empty field; the plain pin says nothing. */
export const PLACE_WORDS: Record<PlaceIcon, string> = {
	home: 'Home',
	work: 'Work',
	school: 'School',
	shopping: 'Shopping',
	sports: 'Sports',
	family: 'Family',
	place: ''
};
export type PlaceIcon = keyof typeof PLACE_ICONS;

export const NAME_MAX = 40;
export const RADIUS_MIN_M = 50;
export const RADIUS_MAX_M = 1000;
export const RADIUS_DEFAULT_M = PLACE_RADIUS_M;
export const PLACES_MAX = 1000;

/** A name cut to NAME_MAX, in code points as the database counts them. */
export const clipName = (name: string): string =>
	[...name.trim()].slice(0, NAME_MAX).join('').trim();

export interface PlaceInput {
	name: string;
	icon: PlaceIcon;
	lat: number;
	lon: number;
	radiusM: number;
}

export interface NamedPlace extends PlaceInput {
	id: number;
}

export type Circle = Pick<PlaceInput, 'lat' | 'lon' | 'radiusM'>;

/** A found spot the user never wants offered again. */
export interface DismissedPlace extends Circle {
	id: number;
}

/** The nearest place whose own radius holds the point, else null. */
export function placeAt<P extends Circle>(
	places: readonly P[],
	lat: number | null | undefined,
	lon: number | null | undefined
): P | null {
	if (lat == null || lon == null) return null;
	let best: P | null = null;
	let bestD = Infinity;
	for (const p of places) {
		// A degree of latitude is over 111 km: most places of a long list end here,
		// without the trigonometry.
		if (Math.abs(p.lat - lat) * 111_000 > p.radiusM) continue;
		const d = haversineM(p.lat, p.lon, lat, lon);
		if (d <= p.radiusM && d < bestD) {
			best = p;
			bestD = d;
		}
	}
	return best;
}

export interface Ends {
	startLat?: number;
	startLon?: number;
	endLat?: number;
	endLon?: number;
}

/** "Home → Work", "Home →" or "→ Work"; null when neither end is in a place. */
export function routeLabel(places: readonly NamedPlace[], d: Ends): string | null {
	const from = placeAt(places, d.startLat, d.startLon)?.name;
	const to = placeAt(places, d.endLat, d.endLon)?.name;
	if (!from && !to) return null;
	return [from, '→', to].filter(Boolean).join(' ');
}

const num = (v: unknown, lo: number, hi: number) =>
	typeof v === 'number' && v >= lo && v <= hi ? v : null;

/** The circle of a request body, or what is wrong with it. */
export function parseCircle(body: unknown): Circle | string {
	if (!body || typeof body !== 'object') return 'Body must be a JSON object';
	const b = body as Record<string, unknown>;
	const lat = num(b.lat, -90, 90);
	const lon = num(b.lon, -180, 180);
	if (lat === null || lon === null) return 'lat and lon must be degrees';
	const radiusM = num(b.radiusM ?? RADIUS_DEFAULT_M, RADIUS_MIN_M, RADIUS_MAX_M);
	if (radiusM === null) return `radiusM must be ${RADIUS_MIN_M} to ${RADIUS_MAX_M}`;
	return { lat, lon, radiusM: Math.round(radiusM) };
}

/** A request body as a place, or what is wrong with it. */
export function parsePlaceInput(body: unknown): PlaceInput | string {
	if (!body || typeof body !== 'object') return 'Body must be a JSON object';
	const b = body as Record<string, unknown>;
	const name = typeof b.name === 'string' ? b.name.trim() : '';
	// Code points, as the database counts characters.
	const length = [...name].length;
	if (length < 1 || length > NAME_MAX) return `name must be 1 to ${NAME_MAX} characters`;
	const icon = b.icon ?? 'place';
	if (typeof icon !== 'string' || !Object.hasOwn(PLACE_ICONS, icon))
		return `icon must be one of ${Object.keys(PLACE_ICONS).join(', ')}`;
	const circle = parseCircle(body);
	if (typeof circle === 'string') return circle;
	return { name, icon: icon as PlaceIcon, ...circle };
}
