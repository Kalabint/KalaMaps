/**
 * The drive picture's track: where the line breaks, how far along each fix lies
 * and the thinning to the picture's pixels.
 * Pure functions of the fixes; no canvas, no DOM.
 */

import { droveOn, MIN_TRIP_EXTENT_M } from '$lib/shared/trips';
import { haversineM } from '$lib/utils/pulseRoutine';

export interface PicturePoint {
	ts: number;
	lat: number;
	lng: number;
	/** km/h */
	speed: number;
	/** Metres; 0 is what the track endpoint sends for a fix without altitude. */
	alt?: number;
}

/** A fix of a drawn run: `way` is the metres driven up to it. */
export interface WayPoint extends PicturePoint {
	way: number;
}

/**
 * The track as unbroken runs, broken between drives; the way across counts where
 * the car moved. A stand's wander (both speeds 0) adds none.
 */
export function splitRuns(points: readonly PicturePoint[]): WayPoint[][] {
	const usable = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
	const runs: WayPoint[][] = [];
	let run: WayPoint[] = [];
	let way = 0;
	for (let i = 0; i < usable.length; i++) {
		const p = usable[i];
		const q = usable[i - 1];
		if (q) {
			const d = haversineM(q.lat, q.lng, p.lat, p.lng);
			// A stand's long silence at one spot needs no gap in the line.
			if (!droveOn((p.ts - q.ts) / 1000) && d > MIN_TRIP_EXTENT_M) {
				if (run.length > 1) runs.push(run);
				run = [];
			}
			if (q.speed > 0 || p.speed > 0 || d > MIN_TRIP_EXTENT_M) way += d;
		}
		run.push({ ...p, way });
	}
	if (run.length > 1) runs.push(run);
	return runs;
}

/**
 * Keeps about one point per `step` of the plane (`x`, `y`) and, within each
 * step, the slowest, the fastest and the farthest off, so a stop, the top speed
 * and a corner survive. The run's ends stay.
 */
export function thin<T extends { x: number; y: number; kmh: number }>(
	run: readonly T[],
	step: number
): T[] {
	if (run.length <= 2) return [...run];
	const out: T[] = [run[0]];
	let i = 1;
	while (i < run.length - 1) {
		const from = out[out.length - 1];
		let slow = i;
		let fast = i;
		let far = i;
		let farD = -1;
		let j = i;
		for (; j < run.length - 1; j++) {
			const d = Math.hypot(run[j].x - from.x, run[j].y - from.y);
			if (run[j].kmh < run[slow].kmh) slow = j;
			if (run[j].kmh > run[fast].kmh) fast = j;
			if (d > farD) {
				farD = d;
				far = j;
			}
			if (d >= step) {
				j++;
				break;
			}
		}
		for (const k of [...new Set([slow, fast, far, j - 1])].sort((a, b) => a - b)) out.push(run[k]);
		i = j;
	}
	out.push(run[run.length - 1]);
	return out;
}

/** The ends of the drawn line, the only positions a picture may name; null without a line. */
export function pictureEnds(
	points: readonly PicturePoint[]
): [{ lat: number; lng: number }, { lat: number; lng: number }] | null {
	const runs = splitRuns(points);
	const tail = runs[runs.length - 1];
	if (!tail) return null;
	const at = ({ lat, lng }: WayPoint) => ({ lat, lng });
	return [at(runs[0][0]), at(tail[tail.length - 1])];
}
