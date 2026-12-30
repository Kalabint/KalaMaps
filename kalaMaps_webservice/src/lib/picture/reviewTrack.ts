/**
 * The geometry of a review's ways, for the map on the page and for the picture:
 * how often each place was driven and where the device mostly was. Pure functions.
 */
import type { ReviewTrack } from '$lib/shared/review';
import { isoLocal } from '$lib/utils/dateLabels';

/** [lon, lat] */
export type Way = [number, number][];

export function decodeTrack(track: ReviewTrack): Way[] {
	return track.runs.map((r) => {
		let x = 0;
		let y = 0;
		const way: Way = [];
		for (let i = 0; i + 1 < r.length; i += 2) {
			x += r[i];
			y += r[i + 1];
			way.push([x / 1e5, y / 1e5]);
		}
		return way;
	});
}

const M_LAT = 110_540;
const mLon = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

export type Bounds = [[number, number], [number, number]];

/** Around the ways, leaving out `trim` of the way's length on each of the four sides. */
export function boundsOf(ways: readonly Way[], trim = 0): Bounds | null {
	const lon: [number, number][] = [];
	const lat: [number, number][] = [];
	let total = 0;
	for (const way of ways)
		for (let i = 1; i < way.length; i++) {
			const [a, b] = [way[i - 1], way[i]];
			const len = Math.hypot((b[0] - a[0]) * mLon(a[1]), (b[1] - a[1]) * M_LAT);
			total += len;
			lon.push([a[0], len / 2], [b[0], len / 2]);
			lat.push([a[1], len / 2], [b[1], len / 2]);
		}
	if (!lon.length) return null;
	const span = (v: [number, number][]) => {
		v.sort((a, b) => a[0] - b[0]);
		const at = (share: number) => {
			let sum = 0;
			for (const [x, w] of v) {
				sum += w;
				if (sum >= share * total) return x;
			}
			return v[v.length - 1][0];
		};
		return trim ? [at(trim), at(1 - trim)] : [v[0][0], v[v.length - 1][0]];
	};
	const [w, e] = span(lon);
	const [s, n] = span(lat);
	return [
		[w, s],
		[e, n]
	];
}

/** The share of the way left out on each side of "where the device mostly was". */
export const MOSTLY_TRIM = 0.04;

/** Whether the whole track reaches much further than where the device mostly was. */
export function reachesFurther(mostly: Bounds, all: Bounds): boolean {
	const size = (b: Bounds) => Math.max((b[1][0] - b[0][0]) * 0.7, b[1][1] - b[0][1]);
	return size(all) > 1.3 * size(mostly);
}

/** The classes of "how often", from once to most. */
export const LEVELS = 4;

/**
 * Per day of `days`, or per month ("YYYY-MM"), the ways that start on it, in the
 * browser's zone, as the track was asked for.
 */
export function waysByDay(
	ways: readonly Way[],
	starts: readonly number[],
	days: readonly string[]
): Way[][] {
	const own = new Map<string, Way[]>(days.map((d) => [d, []]));
	const length = days[0]?.length;
	ways.forEach((way, i) =>
		own.get(isoLocal(new Date(starts[i] * 1000)).slice(0, length))?.push(way)
	);
	return [...own.values()];
}

/**
 * The ways cut into pieces by how many of them pass each place: a grid of
 * `cellM`, each way counted once per cell, the classes on a log scale up to the
 * busiest. Pieces of one class are drawn once per cell pair, so a commute is one
 * line and not fifty.
 */
export function countWays(ways: readonly Way[], cellM: number): Way[][] {
	return countWaysBy([ways], cellM)[0];
}

/**
 * countWays of one group after the other: each group's own pieces, in the classes
 * their places have reached by then, on the scale of all groups together.
 */
export function countWaysBy(groups: readonly (readonly Way[])[], cellM: number): Way[][][] {
	const lat0 = groups.find((g) => g.length)?.[0][0]?.[1] ?? 0;
	const sx = cellM / mLon(lat0);
	const sy = cellM / M_LAT;
	const key = (lon: number, lat: number) => `${Math.floor(lon / sx)},${Math.floor(lat / sy)}`;
	type Cells = Map<string, { n: number; last: number }>;
	/** Adds `ways` to `seen`; `first` numbers them apart from those before. */
	const count = (seen: Cells, ways: readonly Way[], first: number) =>
		ways.forEach((way, k) => {
			const id = first + k;
			for (let i = 1; i < way.length; i++) {
				const [a, b] = [way[i - 1], way[i]];
				const steps = Math.max(
					1,
					Math.ceil(Math.max(Math.abs(b[0] - a[0]) / sx, Math.abs(b[1] - a[1]) / sy) * 2)
				);
				for (let j = 0; j <= steps; j++) {
					const f = j / steps;
					const c = key(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f);
					const cell = seen.get(c);
					if (!cell) seen.set(c, { n: 1, last: id });
					else if (cell.last !== id) {
						cell.n++;
						cell.last = id;
					}
				}
			}
		});
	const whole: Cells = new Map();
	let id = 0;
	for (const ways of groups) {
		count(whole, ways, id);
		id += ways.length;
	}
	let top = 8;
	for (const c of whole.values()) top = Math.max(top, c.n);
	// One group has reached everything: no second count.
	const reached: Cells = groups.length > 1 ? new Map() : whole;
	id = 0;
	return groups.map((ways) => {
		if (reached !== whole) count(reached, ways, id);
		id += ways.length;
		const out: Way[][] = Array.from({ length: LEVELS }, () => []);
		const drawn = new Set<string>();
		for (const way of ways) {
			let piece: Way = [];
			let level = -1;
			const flush = () => {
				if (piece.length > 1) out[level].push(piece);
				piece = [];
			};
			for (let i = 1; i < way.length; i++) {
				const [a, b] = [way[i - 1], way[i]];
				const n = reached.get(key((a[0] + b[0]) / 2, (a[1] + b[1]) / 2))?.n ?? 1;
				const l = Math.min(LEVELS - 1, Math.floor((Math.log(n) / Math.log(top)) * LEVELS));
				const ka = key(...a);
				const kb = key(...b);
				const pair = ka < kb ? `${ka};${kb}` : `${kb};${ka}`;
				// Within one cell this leaves at most a cell's length out, under a line's width.
				if (drawn.has(pair)) {
					flush();
					continue;
				}
				drawn.add(pair);
				if (l !== level) flush();
				level = l;
				if (!piece.length) piece.push(a);
				piece.push(b);
			}
			flush();
		}
		return out;
	});
}

/** The grid for a view that shows `bounds`: about a line width, and never finer than the points. */
export function cellFor(bounds: Bounds): number {
	const [[w, s], [e, n]] = bounds;
	return Math.max(120, Math.max((e - w) * mLon(s), (n - s) * M_LAT) / 300);
}

const apart = (a: [number, number], b: [number, number]) =>
	Math.hypot((b[0] - a[0]) * mLon(a[1]), (b[1] - a[1]) * M_LAT);

/**
 * The two spots a review's picture may name: where the device is mostly based and
 * the far end of its ways. Both are points of the drawn ways.
 */
export function namedSpots(
	ways: readonly Way[],
	usual: [number, number] | null
): [{ lat: number; lng: number }, { lat: number; lng: number }] | null {
	const points = ways.flat();
	if (!points.length || !usual) return null;
	let near = points[0];
	for (const p of points) if (apart(usual, p) < apart(usual, near)) near = p;
	let far = near;
	for (const p of points) if (apart(near, p) > apart(near, far)) far = p;
	const at = ([lng, lat]: [number, number]) => ({ lat, lng });
	return [at(near), at(far)];
}
