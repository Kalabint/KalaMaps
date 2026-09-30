/**
 * Pulses running outward from a clicked point along the paths the map already
 * has, while what was clicked loads: a dot per path every EMIT_MS, each taking
 * RUN_MS to reach the path's end and fading on the way.
 */

import { writable, type Readable } from 'svelte/store';
import { cumulativeKm, pointAtKm } from '$lib/utils/routeGeometry';

export const EMIT_MS = 450;
export const RUN_MS = 1300;

export type PulseDot = { position: [number, number]; alpha: number };
type Path = { coords: [number, number][]; cum: Float64Array };

/** The dots at `t` ms after the start. A single-point path pulses in place. */
export function pulseDotsAt(paths: Path[], t: number): PulseDot[] {
	const out: PulseDot[] = [];
	for (let k = Math.max(0, Math.floor((t - RUN_MS) / EMIT_MS) + 1); k * EMIT_MS <= t; k++) {
		const u = (t - k * EMIT_MS) / RUN_MS;
		for (const p of paths)
			out.push({ position: pointAtKm(p.coords, p.cum, u * p.cum[p.cum.length - 1]), alpha: 1 - u });
	}
	return out;
}

const dots = writable<PulseDot[]>([]);
export const pulseDots: Readable<PulseDot[]> = { subscribe: dots.subscribe };

let raf = 0;

/** Pulse from the paths' shared first point along each; replaces a running pulse. */
export function startPulse(paths: [number, number][][]): void {
	stopPulse();
	const ps = paths
		.filter((c) => c.length > 0)
		.map((coords) => ({ coords, cum: cumulativeKm(coords) }));
	if (!ps.length) return;
	const start = performance.now();
	const frame = () => {
		dots.set(pulseDotsAt(ps, performance.now() - start));
		raf = requestAnimationFrame(frame);
	};
	frame();
}

export function stopPulse(): void {
	if (raf) cancelAnimationFrame(raf);
	raf = 0;
	dots.set([]);
}
