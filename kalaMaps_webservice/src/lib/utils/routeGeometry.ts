// Pure route-geometry helpers for chart <-> map linking (no DOM; unit-tested).
const R_KM = 6371;

export function haversineKm(a: [number, number], b: [number, number]): number {
	const dLat = ((b[1] - a[1]) * Math.PI) / 180;
	const dLon = ((b[0] - a[0]) * Math.PI) / 180;
	const la1 = (a[1] * Math.PI) / 180;
	const la2 = (b[1] * Math.PI) / 180;
	const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
	return 2 * R_KM * Math.asin(Math.sqrt(h));
}

/** Cumulative km at each route vertex (index 0 = 0). Compute once per route. */
export function cumulativeKm(coords: [number, number][]): Float64Array {
	const out = new Float64Array(coords.length);
	for (let i = 1; i < coords.length; i++)
		out[i] = out[i - 1] + haversineKm(coords[i - 1], coords[i]);
	return out;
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
