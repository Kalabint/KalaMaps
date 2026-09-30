/**
 * Flow particles running outward from a clicked point along the paths the map
 * already has, while what was clicked loads: one particle per path (TripsLayer:
 * a head with a fading tail), easing out over RUN_MS, then again. Without a path
 * a ring grows from the point instead.
 */

import { writable, type Readable } from 'svelte/store';
import { cumulativeKm } from '$lib/utils/routeGeometry';

export const RUN_MS = 1800;
/** Tail length, in ms of the run. */
export const TRAIL_MS = 700;
/** One run, the tail running out, and a breath before the next. */
export const CYCLE_MS = RUN_MS + TRAIL_MS + 300;
const RING_PX = 22;

export type PulseTrip = { path: [number, number][]; timestamps: number[] };
export type Pulse = { trips: PulseTrip[]; at: [number, number]; time: number };

/** Vertex times along `coords`, ease-out: the particle leaves fast and settles at the end. */
export function particleTrip(coords: [number, number][]): PulseTrip {
	const cum = cumulativeKm(coords);
	const total = cum[cum.length - 1];
	return {
		path: coords,
		timestamps: Array.from(cum, (km) => (total > 0 ? RUN_MS * (1 - Math.sqrt(1 - km / total)) : 0))
	};
}

/** The fallback ring at cycle time `time`: radius in px and opacity. */
export function ringAt(time: number): { px: number; alpha: number } {
	const u = Math.min(1, time / RUN_MS);
	return { px: 4 + (RING_PX - 4) * (1 - (1 - u) ** 2), alpha: 1 - u };
}

const state = writable<Pulse | null>(null);
export const pulse: Readable<Pulse | null> = { subscribe: state.subscribe };

let raf = 0;

/**
 * Particles from `at` along each path (each starting at `at`); replaces a
 * running pulse. Paths under two points leave the ring.
 */
export function startPulse(at: [number, number], paths: [number, number][][]): void {
	stopPulse();
	const trips = paths.filter((c) => c.length > 1).map(particleTrip);
	const start = performance.now();
	const frame = () => {
		state.set({ trips, at, time: (performance.now() - start) % CYCLE_MS });
		raf = requestAnimationFrame(frame);
	};
	frame();
}

export function stopPulse(): void {
	if (raf) cancelAnimationFrame(raf);
	raf = 0;
	state.set(null);
}
