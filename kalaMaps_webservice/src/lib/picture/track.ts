/**
 * The drive picture's track: where the line breaks, how far along each fix lies,
 * what the Privacy circle leaves out, and the thinning to the picture's pixels.
 * Pure functions of the fixes; no canvas, no DOM.
 */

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

/** A silence longer than this, with ground covered across it, is a gap. */
const GAP_S = 120;
/** ...and longer than this many of the drive's usual spacings, for trackers that send rarely. */
const GAP_SPACINGS = 5;
/** Ground that has to be covered for a break, metres: a stand is no gap. */
const GAP_M = 200;
/** Faster than this and not borne out by the reported speeds: a bad position, not a drive. */
const JUMP_KMH = 400;

type LatLng = { lat: number; lng: number };

// Generic, so that a caller's literal may carry more than the two.
export function metresBetween<A extends LatLng, B extends LatLng>(a: A, b: B): number {
	const rad = Math.PI / 180;
	const dLat = (b.lat - a.lat) * rad;
	const dLng = (b.lng - a.lng) * rad;
	const h =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
	return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function medianSpacingS(points: readonly PicturePoint[]): number {
	const dt = points.slice(1).map((p, i) => (p.ts - points[i].ts) / 1000);
	dt.sort((a, b) => a - b);
	return dt.length ? dt[dt.length >> 1] : 0;
}

/** A user's Privacy circle: positions inside are left out of what they share. */
export interface Circle {
	lat: number;
	lon: number;
	radiusM: number;
}

export function inCircles(p: LatLng, around: readonly Circle[]): boolean {
	return around.some((c) => metresBetween({ lat: c.lat, lng: c.lon }, p) <= c.radiusM);
}

/**
 * The track as unbroken runs. A silence with ground covered stays a gap (the way
 * across it still counts); an implausible jump breaks the line and counts
 * nothing, so a lone far position is a run of one and is dropped. A stand's
 * wander (both speeds 0) adds no way.
 */
export function splitRuns(
	points: readonly PicturePoint[],
	around: readonly Circle[] = []
): WayPoint[][] {
	const usable = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
	const silenceS = Math.max(GAP_S, GAP_SPACINGS * medianSpacingS(usable));
	const runs: WayPoint[][] = [];
	let run: WayPoint[] = [];
	let way = 0;
	for (let i = 0; i < usable.length; i++) {
		const p = usable[i];
		const q = usable[i - 1];
		// The line breaks at a circle, and what lies inside adds no way.
		if (inCircles(p, around)) {
			if (run.length > 1) runs.push(run);
			run = [];
			continue;
		}
		if (q && !inCircles(q, around)) {
			const d = metresBetween(q, p);
			const s = Math.max((p.ts - q.ts) / 1000, 0.001);
			const borne = ((q.speed + p.speed) / 2 / 3.6) * s;
			const jump = d > GAP_M && (d / s) * 3.6 > JUMP_KMH && d > 2 * borne + GAP_M;
			const silent = s > silenceS && d > GAP_M;
			if (jump || silent) {
				if (run.length > 1) runs.push(run);
				run = [];
			}
			if (!jump && (q.speed > 0 || p.speed > 0 || silent)) way += d;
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
	points: readonly PicturePoint[],
	around: readonly Circle[] = []
): [{ lat: number; lng: number }, { lat: number; lng: number }] | null {
	const runs = splitRuns(points, around);
	const tail = runs[runs.length - 1];
	if (!tail) return null;
	const at = ({ lat, lng }: WayPoint) => ({ lat, lng });
	return [at(runs[0][0]), at(tail[tail.length - 1])];
}
