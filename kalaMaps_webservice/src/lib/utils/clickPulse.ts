/**
 * Flow particles running outward both ways from a clicked fix along the track
 * the map already has, while what was clicked loads: one particle per direction
 * (TripsLayer: a head with a fading tail), easing out over RUN_MS, then again.
 * The track they pass stays drawn behind them: the particle paths as its casing
 * and one speed-coloured segment per fix pair as its core, revealed by time
 * (`reveal`) so the data is built once per click. Without a track a ring grows
 * from the point instead.
 */

import { writable, type Readable } from 'svelte/store';
import { cumulativeKm } from '$lib/utils/routeGeometry';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

export const RUN_MS = 1800;
/** Tail length, in ms of the run. */
export const TRAIL_MS = 700;
/** One run, the tail running out, and a breath before the next. */
export const CYCLE_MS = RUN_MS + TRAIL_MS + 300;
const RING_PX = 22;

export type PulseTrip = { path: [number, number][]; timestamps: number[] };
export type PulseSegment = {
	path: [[number, number], [number, number]];
	timestamps: [number, number];
	/** km/h of the segment's earlier fix. */
	speed: number;
};
export type Pulse = {
	trips: PulseTrip[];
	core: PulseSegment[];
	at: [number, number];
	/** Particle time within the cycle, ms. */
	time: number;
	/** How far the drawn track has been revealed, ms; RUN_MS after the first run. */
	reveal: number;
};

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

/**
 * The particle paths from index `c` of `track` (back and forward, each starting
 * there), and the track's segments oriented outward from `c` with the times the
 * particles reach their ends.
 */
export function pulsePaths(
	track: TrackPoint[],
	c: number
): { trips: PulseTrip[]; core: PulseSegment[] } {
	const at = (p: TrackPoint): [number, number] => [p.lng, p.lat];
	const back = track
		.slice(0, c + 1)
		.reverse()
		.map(at);
	const fwd = track.slice(c).map(at);
	const tb = back.length > 1 ? particleTrip(back) : null;
	const tf = fwd.length > 1 ? particleTrip(fwd) : null;
	const reach = (j: number) =>
		j >= c ? (tf?.timestamps[j - c] ?? 0) : (tb?.timestamps[c - j] ?? 0);
	const core: PulseSegment[] = [];
	for (let j = 0; j + 1 < track.length; j++) {
		const [near, far] = j + 1 <= c ? [j + 1, j] : [j, j + 1];
		core.push({
			path: [at(track[near]), at(track[far])],
			timestamps: [reach(near), reach(far)],
			speed: track[j].speed
		});
	}
	return { trips: [tb, tf].filter((x): x is PulseTrip => x !== null), core };
}

const state = writable<Pulse | null>(null);
export const pulse: Readable<Pulse | null> = { subscribe: state.subscribe };

let raf = 0;

/** Particles from `at` both ways along `track` from its index `c`; replaces a running pulse. */
export function startPulse(at: [number, number], track: TrackPoint[], c: number): void {
	stopPulse();
	const { trips, core } = pulsePaths(track, c);
	const start = performance.now();
	const frame = () => {
		const t = performance.now() - start;
		state.set({ trips, core, at, time: t % CYCLE_MS, reveal: Math.min(t, RUN_MS) });
		raf = requestAnimationFrame(frame);
	};
	frame();
}

export function stopPulse(): void {
	if (raf) cancelAnimationFrame(raf);
	raf = 0;
	state.set(null);
}
