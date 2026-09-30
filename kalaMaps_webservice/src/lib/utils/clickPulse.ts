/**
 * Flow particles running outward both ways from a clicked fix along the track
 * the map already has, while what was clicked loads: one particle per direction
 * (TripsLayer: a head with a fading tail), easing out over RUN_MS, then again.
 * The track they pass stays drawn behind them (`pulseLine`, ends at the heads
 * during the first run, whole after it). Without a track a ring grows from the
 * point instead.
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

/** Point between track[from] (reached at t0) and track[to] (at t1), at time t. */
function head(track: TrackPoint[], from: number, to: number, t0: number, t1: number, t: number) {
	const u = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
	const a = track[from];
	const b = track[to];
	return { ...a, lng: a.lng + u * (b.lng - a.lng), lat: a.lat + u * (b.lat - a.lat) };
}

/**
 * The part of `track` the particles have passed `t` ms after leaving index `c`;
 * back[i] / fwd[i] are the times they reach track[c - i] / track[c + i].
 */
export function revealedAt(
	track: TrackPoint[],
	c: number,
	back: number[],
	fwd: number[],
	t: number
): TrackPoint[] {
	let i = 0;
	while (i + 1 < fwd.length && fwd[i + 1] <= t) i++;
	let k = 0;
	while (k + 1 < back.length && back[k + 1] <= t) k++;
	const out = track.slice(c - k, c + i + 1);
	if (i + 1 < fwd.length) out.push(head(track, c + i, c + i + 1, fwd[i], fwd[i + 1], t));
	if (k + 1 < back.length) out.unshift(head(track, c - k, c - k - 1, back[k], back[k + 1], t));
	return out;
}

const state = writable<Pulse | null>(null);
export const pulse: Readable<Pulse | null> = { subscribe: state.subscribe };
const line = writable<TrackPoint[] | null>(null);
export const pulseLine: Readable<TrackPoint[] | null> = { subscribe: line.subscribe };

let raf = 0;

/** Particles from `at` both ways along `track` from its index `c`; replaces a running pulse. */
export function startPulse(at: [number, number], track: TrackPoint[], c: number): void {
	stopPulse();
	const coords = (pts: TrackPoint[]) => pts.map((p) => [p.lng, p.lat] as [number, number]);
	const back = coords(track.slice(0, c + 1).reverse());
	const fwd = coords(track.slice(c));
	const tb = back.length > 1 ? particleTrip(back) : null;
	const tf = fwd.length > 1 ? particleTrip(fwd) : null;
	const trips = [tb, tf].filter((x): x is PulseTrip => x !== null);
	const backT = tb?.timestamps ?? [0];
	const fwdT = tf?.timestamps ?? [0];
	let revealed = track.length < 2;
	const start = performance.now();
	const frame = () => {
		const t = performance.now() - start;
		state.set({ trips, at, time: t % CYCLE_MS });
		if (!revealed) {
			revealed = t >= RUN_MS;
			line.set(revealed ? track : revealedAt(track, c, backT, fwdT, t));
		}
		raf = requestAnimationFrame(frame);
	};
	frame();
}

export function stopPulse(): void {
	if (raf) cancelAnimationFrame(raf);
	raf = 0;
	state.set(null);
	line.set(null);
}
