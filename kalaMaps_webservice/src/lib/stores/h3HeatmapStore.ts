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
	return Math.round(((angle % 360) + 360) % 360 / 30) % 12;
}

/** 0–167: day_of_week * 24 + hour (Mon=0). Controls which time slice is displayed. */
export const selectedTimeBin = writable<number>(
	typeof window !== 'undefined' ? currentHourOfWeek() : 42
);

/** 0–11 H3 direction bin, or null for all-direction aggregate. */
export const selectedDirectionBin = writable<number | null>(null);

/** Color metric: 'density' = point count n, 'speed' = speed P50. */
export const colorMode = writable<'density' | 'speed'>('density');

/** Whether to render hexagons as extruded 3D columns. */
export const extruded = writable<boolean>(true);

/** Toggle the heatmap layer on/off. */
export const showHeatmap = writable<boolean>(true);
