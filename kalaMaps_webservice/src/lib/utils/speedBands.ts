/**
 * Speed bands — the single definition of "which speed bands" for Pulse's
 * time-at-speed tile, shared by the SQL aggregation (pulse.ts) and the
 * client's bar rendering, so the boundaries drawn on screen are always the
 * boundaries the database actually summed.
 *
 * Colour comes from the app's existing speed scale (colormap.ts's
 * speedColorKmh / SPEED_SCALE_KMH, the same 0..200 km/h ramp trip tracks and
 * the traffic map already use) — a band tile must not invent a second
 * palette that means something different at the same km/h.
 */
import { speedColorKmh } from '$lib/utils/colormap';

export interface SpeedBand {
	label: string;
	/** Inclusive lower bound, km/h. */
	minKmh: number;
	/** Exclusive upper bound, km/h; Infinity for the top band. */
	maxKmh: number;
}

/**
 * 0-10 is deliberately its own band rather than folded into "stopped": a
 * device idles at 0 (dwell beads) and a device crawling in traffic both land
 * under 10, and the page's job here is a coarse time-at-speed profile, not a
 * stationary/moving split (that distinction is already `movingS` on the
 * hero). Bands above widen because speed itself is not evenly interesting —
 * the difference between 65 and 75 km/h means little, between 5 and 15 does.
 */
export const SPEED_BANDS: SpeedBand[] = [
	{ label: '0-10', minKmh: 0, maxKmh: 10 },
	{ label: '10-30', minKmh: 10, maxKmh: 30 },
	{ label: '30-60', minKmh: 30, maxKmh: 60 },
	{ label: '60-90', minKmh: 60, maxKmh: 90 },
	{ label: '90+', minKmh: 90, maxKmh: Infinity }
];

/** The band's own representative colour, for a legend swatch or a bar segment. */
export function speedBandColor(band: SpeedBand): [number, number, number, number] {
	// The midpoint of a band reads better than its floor: "90+" would otherwise
	// share the exact hue of "60-90"'s own upper edge. Capped so the open-ended
	// top band still lands inside the fixed 0..200 scale rather than clamping
	// to the scale's own ceiling colour for every value past it.
	const mid = Number.isFinite(band.maxKmh) ? (band.minKmh + band.maxKmh) / 2 : band.minKmh + 25;
	return speedColorKmh(mid);
}
