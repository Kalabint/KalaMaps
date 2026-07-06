import { writable } from 'svelte/store';

/** Returns the current hour-of-week in Mon=0 convention (0–167). */
function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
}

/**
 * Map a compass angle (0–360°) to the nearest H3 12-bin index (0–11).
 * Approximates the H3-aligned bins as evenly spaced at 30° intervals.
 */
export function angleToBin(angle: number): number {
	return Math.round((((angle % 360) + 360) % 360) / 30) % 12;
}

/** 0–167: day_of_week * 24 + hour (Mon=0). Controls which time slice is displayed. */
export const selectedTimeBin = writable<number>(
	typeof window !== 'undefined' ? currentHourOfWeek() : 42
);

/** Time aggregation mode:
 *  'none' = exact hour-of-week (0-167)
 *  'day'  = hour-of-day average across all days (0-23)
 *  'all'  = everything aggregated, no time filter
 */
export const collapseMode = writable<'none' | 'day' | 'all'>('all');

/** 0–11 H3 direction bin, or null for all-direction aggregate. */
export const selectedDirectionBin = writable<number | null>(null);

/**
 * Color metric:
 *   'speed'  = speed P50 (typical speed, 0–200 km/h)
 *   'spread' = P90 − P50 (speed inconsistency, 0–60 km/h range)
 *   'density' = point count n (redundant with height, kept for reference)
 *   'brake'  = hard-braking time fraction (brake_t/t, v2 only; junction/roundabout detector)
 *   'accel'  = acceleration RMS (stop-and-go intensity, v2 only)
 */
export const colorMode = writable<'speed' | 'spread' | 'density' | 'brake' | 'accel'>('speed');

/** Whether to render hexagons as extruded 3D columns. */
export const extruded = writable<boolean>(true);

/** Toggle the heatmap layer on/off. */
export const showHeatmap = writable<boolean>(true);

/**
 * H3 data source:
 *   'v2' = km_h3_agg_v2 line-hex (occupancy/dist/accel) — the LIVE path, default
 *   'v1' = the frozen pre-cutover km_h3_agg set, kept for comparison
 */
export const dataSource = writable<'v1' | 'v2'>('v2');

/**
 * Speed band (km/h) for v2 occupancy height: column height counts only time spent moving
 * inside [floor, ceil]. floor 0 + ceil 200 = total occupancy; floor 2 = moving-only
 * (v1's old ingest filter, recovered live); a narrow band isolates one speed regime
 * (e.g. 10-30 cycling). Query-time on the time-weighted tdigest CDF — no rebuild.
 */
export const speedFloor = writable<number>(0);
export const speedCeil = writable<number>(200);

/**
 * Accel severity threshold (m/s²) for the Braking/Accel colour modes — one knob, both
 * sides of the 0-centered signed accel tdigest (clamp ±15). 2.5 ≈ firm; 5 ≈ hard;
 * 8+ ≈ emergency-stop territory. Query-time on the digest — no rebuild.
 */
export const accelThresh = writable<number>(2.5);
