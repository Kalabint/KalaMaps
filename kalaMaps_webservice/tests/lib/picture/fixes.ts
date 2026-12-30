import type { PicturePoint } from '$lib/picture/track';

/** Degrees of latitude per metre, on invented ground near 47 N. */
export const LAT_M = 1 / 111_195;

/** `n` fixes heading north, `stepM` apart and `stepS` seconds apart. */
export function north(
	n: number,
	stepM: number,
	opts: { speed?: number; stepS?: number; lat?: number; lng?: number; t?: number } = {}
): PicturePoint[] {
	const { speed = 72, stepS = 5, lat = 47, lng = 1, t = 0 } = opts;
	return Array.from({ length: n }, (_, i) => ({
		ts: t + i * stepS * 1000,
		lat: lat + i * stepM * LAT_M,
		lng,
		speed,
		alt: 0
	}));
}
