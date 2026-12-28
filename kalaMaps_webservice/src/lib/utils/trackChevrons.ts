/**
 * Which way a track was driven: places and headings for small chevrons along the
 * drawn line, evenly spaced in web mercator pixels at one whole zoom step. Pure,
 * so a pan has nothing to compute and the choice stays where it is.
 */
import type { TrackSegment } from '$lib/utils/follow/pathClick';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

export const SPACING_PX = 90;
/** No chevron nearer than this to another, where a road doubles back or is driven twice. */
export const APART_PX = 30;
/** Past this the spacing doubles until it fits: a thousand kilometres at street zoom. */
export const MAX_CHEVRONS = 20_000;
/** A fix slower than this within STAND_M of the last one kept is a standing device's scatter. */
const STAND_KMH = 3;
const STAND_M = 25;
/** Half the stretch a heading is read over: this many px, and never less ground than HEAD_M. */
const HEAD_PX = 10;
const HEAD_M = 12;
/** The stretch's ends this much closer than its length: a scribble or a turning point. */
const STRAIGHT = 0.7;
const EARTH_M = 40_075_016.7;

export interface Chevron {
	position: [number, number];
	/** Degrees anticlockwise from east, on the ground. */
	angle: number;
	/** The start fix of the segment it lies on. */
	idx: number;
}

/**
 * The fixes behind a line that is refined as the map moves: `positions` are what
 * the segments were built from, `base` the skeleton that stays. Distances are
 * measured along `base`, so finer detail in view moves no chevron elsewhere.
 */
export interface ChevronAnchor {
	positions: readonly TrackPoint[];
	base: readonly TrackPoint[];
}

interface Vertex {
	x: number; // world px, y down
	y: number;
	lng: number;
	lat: number;
	idx: number;
	d: number; // px of line driven up to here, gaps not counted
}

const xOf = (lng: number, size: number) => ((lng + 180) / 360) * size;
const yOf = (lat: number, size: number) =>
	(0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * size;
const pxPerM = (lat: number, size: number) => size / (EARTH_M * Math.cos((lat * Math.PI) / 180));

/** Unbroken stretches of the segments (the page's gap rule), standing scatter left out. */
function runsOf(segments: readonly TrackSegment[], size: number): Vertex[][] {
	const runs: Vertex[][] = [];
	let run: Vertex[] = [];
	let d = 0;
	const add = (at: number[], idx: number, kmh: number | null) => {
		const [lng, lat] = at;
		const x = xOf(lng, size);
		const y = yOf(lat, size);
		const last = run[run.length - 1];
		if (last) {
			const step = Math.hypot(x - last.x, y - last.y);
			if (step === 0 || (kmh !== null && kmh < STAND_KMH && step < STAND_M * pxPerM(lat, size)))
				return;
			d += step;
		}
		run.push({ x, y, lng, lat, idx, d });
	};
	for (let i = 0; i < segments.length; i++) {
		const s = segments[i];
		const next = segments[i + 1];
		add(s.path[0], s.idx, s.speed);
		if (next && next.idx === s.idx + 1) continue;
		add(s.path[1], s.idx, null);
		if (run.length > 1) runs.push(run);
		run = [];
	}
	return runs;
}

/** Largest i with at(i) <= v, in 0 .. n - 2. */
function floorOf(n: number, at: (i: number) => number, v: number): number {
	let lo = 0;
	let hi = n - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (at(mid) <= v) lo = mid;
		else hi = mid;
	}
	return lo;
}

/**
 * Each vertex's distance measured along the base line: exact at the base's
 * fixes, between them in the share the drawn line has driven.
 */
function anchored(runs: Vertex[][], anchor: ChevronAnchor, size: number): number[][] {
	const { positions, base } = anchor;
	const along = [0];
	for (let i = 1; i < base.length; i++)
		along.push(
			along[i - 1] +
				Math.hypot(
					xOf(base[i].lng, size) - xOf(base[i - 1].lng, size),
					yOf(base[i].lat, size) - yOf(base[i - 1].lat, size)
				)
		);
	const ts: number[] = [];
	const ds: number[] = [];
	const times = runs.map((run) =>
		run.map((v, i) => {
			// The last vertex of a run closes the segment its idx starts.
			const t = positions[i === run.length - 1 && i > 0 ? v.idx + 1 : v.idx].ts;
			ts.push(t);
			ds.push(v.d);
			return t;
		})
	);
	const drivenAt = (t: number) => {
		const i = floorOf(ts.length, (j) => ts[j], t);
		const f = ts[i + 1] > ts[i] ? (t - ts[i]) / (ts[i + 1] - ts[i]) : 0;
		return ds[i] + Math.min(1, Math.max(0, f)) * (ds[i + 1] - ds[i]);
	};
	const last = base.length - 1;
	return runs.map((run, r) =>
		run.map((v, i) => {
			const t = times[r][i];
			// A live tail runs past the base: on from its end at the line's own length.
			if (t >= base[last].ts) return along[last] + Math.max(0, v.d - drivenAt(base[last].ts));
			const k = floorOf(base.length, (j) => base[j].ts, t);
			const from = drivenAt(base[k].ts);
			const span = drivenAt(base[k + 1].ts) - from;
			const f = span > 0 ? Math.min(1, Math.max(0, (v.d - from) / span)) : 0;
			return along[k] + f * (along[k + 1] - along[k]);
		})
	);
}

/** The point `d` px along a run, held to its ends. */
function pointAt(run: Vertex[], d: number) {
	const i = floorOf(run.length, (j) => run[j].d, d);
	const a = run[i];
	const b = run[i + 1];
	const f = Math.min(1, Math.max(0, (d - a.d) / (b.d - a.d)));
	return {
		x: a.x + f * (b.x - a.x),
		y: a.y + f * (b.y - a.y),
		lng: a.lng + f * (b.lng - a.lng),
		lat: a.lat + f * (b.lat - a.lat),
		idx: a.idx,
		d: a.d + f * (b.d - a.d)
	};
}

/**
 * Chevrons of one drive, oldest first. `zoom` is rounded to a whole step; the
 * segments must be in driving order with consecutive `idx` where they join.
 */
export function trackChevrons(
	segments: readonly TrackSegment[],
	zoom: number,
	anchor?: ChevronAnchor
): Chevron[] {
	const size = 512 * 2 ** Math.round(zoom);
	const runs = runsOf(segments, size);
	if (!runs.length) return [];
	const measure =
		anchor && anchor.base.length > 1
			? anchored(runs, anchor, size)
			: runs.map((run) => run.map((v) => v.d));
	const total = measure[measure.length - 1][measure[measure.length - 1].length - 1];
	let spacing = SPACING_PX;
	while (total / spacing > MAX_CHEVRONS) spacing *= 2;

	const out: Chevron[] = [];
	// Placed chevrons by APART_PX cell, x and y in turn.
	const cells = new Map<number, number[]>();
	// One number per cell: a string key each cost most of a long drive's time.
	const cell = (cx: number, cy: number) => cx * 2 ** 24 + cy;
	const taken = (x: number, y: number) => {
		const cx = Math.floor(x / APART_PX);
		const cy = Math.floor(y / APART_PX);
		for (let i = cx - 1; i <= cx + 1; i++)
			for (let j = cy - 1; j <= cy + 1; j++) {
				const held = cells.get(cell(i, j));
				for (let k = 0; held && k < held.length; k += 2)
					if (Math.hypot(held[k] - x, held[k + 1] - y) < APART_PX) return true;
			}
		return false;
	};

	let target = spacing / 2;
	for (let r = 0; r < runs.length; r++) {
		const run = runs[r];
		const m = measure[r];
		const first = run[0].d;
		const end = run[run.length - 1].d;
		const half = Math.max(HEAD_PX, HEAD_M * pxPerM(run[0].lat, size));
		for (let i = 0; i < run.length - 1; i++) {
			for (; target < m[i + 1]; target += spacing) {
				const f = m[i + 1] > m[i] ? Math.max(0, (target - m[i]) / (m[i + 1] - m[i])) : 0;
				const at = run[i].d + f * (run[i + 1].d - run[i].d);
				// Where the line gives no heading (a turning point), the next stretch that does.
				for (let step = 0; step <= 3; step++) {
					const d = Math.min(end, at + step * half);
					const a = pointAt(run, Math.max(first, d - half));
					const b = pointAt(run, Math.min(end, d + half));
					const chord = Math.hypot(b.x - a.x, b.y - a.y);
					if (b.d - a.d < HEAD_PX || chord < STRAIGHT * (b.d - a.d)) continue;
					const p = pointAt(run, d);
					if (taken(p.x, p.y)) break;
					const key = cell(Math.floor(p.x / APART_PX), Math.floor(p.y / APART_PX));
					const held = cells.get(key);
					if (held) held.push(p.x, p.y);
					else cells.set(key, [p.x, p.y]);
					out.push({
						position: [p.lng, p.lat],
						angle: (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI,
						idx: p.idx
					});
					break;
				}
			}
		}
	}
	return out;
}
