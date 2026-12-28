/**
 * Turbo colormap LUT (11 stops, linearly interpolated).
 * Source: Turbo, An Improved Rainbow Colormap for Visualization (Google, 2019)
 */
const TURBO: [number, number, number][] = [
	[48, 18, 59],
	[67, 89, 188],
	[49, 151, 223],
	[26, 204, 183],
	[89, 231, 121],
	[186, 247, 53],
	[248, 197, 38],
	[250, 128, 22],
	[237, 60, 15],
	[185, 15, 5],
	[122, 4, 3]
];

/**
 * Map a normalised value t ∈ [0, 1] to an RGBA colour using the Turbo colormap.
 */
export function turboColor(t: number, alpha = 200): [number, number, number, number] {
	const clamped = Math.max(0, Math.min(0.9999, t)) * (TURBO.length - 1);
	const lo = Math.floor(clamped);
	const hi = lo + 1;
	const f = clamped - lo;
	const a = TURBO[lo];
	const b = TURBO[hi];
	return [
		Math.round(a[0] + (b[0] - a[0]) * f),
		Math.round(a[1] + (b[1] - a[1]) * f),
		Math.round(a[2] + (b[2] - a[2]) * f),
		alpha
	];
}

/** The ramp above as a CSS gradient, for legends. */
export const TURBO_GRADIENT = `linear-gradient(to right, rgb(48, 18, 59), rgb(49, 151, 223), rgb(89, 231, 121), rgb(248, 197, 38), rgb(237, 60, 15), rgb(122, 4, 3))`;

/** The km/h a full-scale Turbo hue means. Every speed-coloured surface shares it. */
export const SPEED_SCALE_KMH = 200;

/**
 * Turbo for a speed already in km/h, over the SAME 0..200 range that
 * trackPoints' getColorForSpeed normalises its knots to. Both scales have to
 * agree: the trip line is drawn directly over the speed-coloured point cloud,
 * and a hue that means 90 km/h in the line and 140 in the points underneath is
 * worse than no colour at all. Fixed range, not the trip's own max: a per-trip
 * max would recolour the line against a cloud that never moves.
 */
export function speedColorKmh(kmh: number, alpha = 255): [number, number, number, number] {
	return turboColor(kmh / SPEED_SCALE_KMH, alpha);
}

/** turboColor as a CSS hex string (for non-deck consumers, e.g. gauge sectors). */
export function turboHex(t: number): string {
	const [r, g, b] = turboColor(t);
	return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
}
