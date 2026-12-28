import { writable } from 'svelte/store';

/** Returns the current hour-of-week in Mon=0 convention (0–167). */
function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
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
export type CollapseMode = 'none' | 'day' | 'all';
export const collapseMode = writable<CollapseMode>('all');

/**
 * Color metric:
 *   'speed'  = speed P50 (typical speed, 0–200 km/h)
 *   'spread' = P90 − P50 (speed inconsistency, 0–60 km/h range)
 *   'density' = point count n (redundant with height, kept for reference)
 *   'brake'  = share of time braking harder than accel_thresh (junction/roundabout detector)
 *   'accel'  = share of time accelerating harder than accel_thresh (stop-and-go)
 */
export type ColorMode = 'speed' | 'spread' | 'density' | 'brake' | 'accel';
export const colorMode = writable<ColorMode>('speed');

/** Whether to render hexagons as extruded 3D columns. */
export const extruded = writable<boolean>(true);

/**
 * Speed band (km/h) for occupancy height: column height counts only time spent moving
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

/** What the Traffic map draws: the hexagon cells, or streams moving along the roads. */
export type TrafficShow = 'cells' | 'flow';
export const trafficShow = writable<TrafficShow>('cells');

/** The Flow view's pause button: the streams stand as strokes. */
export const flowPaused = writable(false);
