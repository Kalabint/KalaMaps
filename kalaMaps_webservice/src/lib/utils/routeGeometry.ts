// Pure route-geometry helpers for chart <-> map linking (no DOM; unit-tested).
const EARTH_R = 6_371_000;

/** Great-circle metres. */
export function haversineM(lon1: number, lat1: number, lon2: number, lat2: number): number {
	const p = Math.PI / 180;
	const a =
		Math.sin(((lat2 - lat1) * p) / 2) ** 2 +
		Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(((lon2 - lon1) * p) / 2) ** 2;
	return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}

export function haversineKm(a: [number, number], b: [number, number]): number {
	return haversineM(a[0], a[1], b[0], b[1]) / 1000;
}

/**
 * Shortest segment, metres, that /api/route-stats counts: `unroll_route` in
 * future_position_stats/bp_route_stats.py skips segments under 0.1 m, and a
 * route with none left answers 400 "Route too short".
 */
export const MIN_SEGMENT_M = 0.1;

/**
 * Whether the server could price this route: at least one segment of
 * MIN_SEGMENT_M or more. A parked device's trail (identical or sub-0.1 m
 * points) has none, so no request is worth sending.
 */
export function routeHasExtent(coords: readonly [number, number][]): boolean {
	for (let i = 1; i < coords.length; i++)
		if (haversineKm(coords[i - 1], coords[i]) * 1000 >= MIN_SEGMENT_M) return true;
	return false;
}

/** Cumulative km at each route vertex (index 0 = 0). Compute once per route. */
export function cumulativeKm(coords: [number, number][]): Float64Array {
	const out = new Float64Array(coords.length);
	for (let i = 1; i < coords.length; i++)
		out[i] = out[i - 1] + haversineKm(coords[i - 1], coords[i]);
	return out;
}

/**
 * The km along the route of its point nearest screen point `p`, when that point
 * is within `maxPx` of it on screen; null otherwise. `view` maps lon/lat to
 * screen px and back (maplibre's Map has both). Only segments crossing the
 * lon/lat box of the square `p` ± `maxPx` are projected, so a long route costs
 * one comparison per vertex.
 */
export function kmNearScreen(
	coords: [number, number][],
	cum: Float64Array,
	p: [number, number],
	maxPx: number,
	view: {
		project(c: [number, number]): { x: number; y: number };
		unproject(p: [number, number]): { lng: number; lat: number };
	}
): number | null {
	const corners = [
		[-1, -1],
		[1, -1],
		[1, 1],
		[-1, 1]
	].map(([dx, dy]) => view.unproject([p[0] + dx * maxPx, p[1] + dy * maxPx]));
	const w = Math.min(...corners.map((c) => c.lng));
	const e = Math.max(...corners.map((c) => c.lng));
	const s = Math.min(...corners.map((c) => c.lat));
	const n = Math.max(...corners.map((c) => c.lat));
	let best = maxPx;
	let km: number | null = null;
	for (let i = 0; i + 1 < coords.length; i++) {
		const a = coords[i];
		const b = coords[i + 1];
		if (Math.max(a[0], b[0]) < w || Math.min(a[0], b[0]) > e) continue;
		if (Math.max(a[1], b[1]) < s || Math.min(a[1], b[1]) > n) continue;
		const A = view.project(a);
		const B = view.project(b);
		const dx = B.x - A.x;
		const dy = B.y - A.y;
		const len2 = dx * dx + dy * dy;
		const u =
			len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - A.x) * dx + (p[1] - A.y) * dy) / len2)) : 0;
		const d = Math.hypot(A.x + u * dx - p[0], A.y + u * dy - p[1]);
		if (d <= best) {
			best = d;
			km = cum[i] + u * (cum[i + 1] - cum[i]);
		}
	}
	return km;
}

/** [lon, lat] at km along the route: clamped, linear interpolation between vertices. */
export function pointAtKm(
	coords: [number, number][],
	cum: Float64Array,
	km: number
): [number, number] {
	if (coords.length === 0) return [0, 0];
	if (coords.length === 1) return coords[0];
	const k = Math.min(Math.max(km, 0), cum[cum.length - 1]);
	let lo = 0;
	let hi = cum.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (cum[m] < k) lo = m + 1;
		else hi = m;
	}
	if (lo === 0) return coords[0];
	const seg = cum[lo] - cum[lo - 1];
	const t = seg > 0 ? (k - cum[lo - 1]) / seg : 0;
	return [
		coords[lo - 1][0] + (coords[lo][0] - coords[lo - 1][0]) * t,
		coords[lo - 1][1] + (coords[lo][1] - coords[lo - 1][1]) * t
	];
}
