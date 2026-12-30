/**
 * The geometry of a review's ways, for the map on the page and for the picture:
 * how often each place was driven and where the device was on most days. Pure functions.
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

function extend(box: Bounds | null, [lon, lat]: readonly [number, number]): Bounds {
	if (!box)
		return [
			[lon, lat],
			[lon, lat]
		];
	const [[w, s], [e, n]] = box;
	return [
		[Math.min(w, lon), Math.min(s, lat)],
		[Math.max(e, lon), Math.max(n, lat)]
	];
}

/** Around all of the ways. */
export function boundsOf(ways: readonly Way[]): Bounds | null {
	let box: Bounds | null = null;
	for (const way of ways) for (const p of way) box = extend(box, p);
	return box;
}

/** The share of the driven days the main area may leave out on each side. */
export const RARE_DAYS = 0.1;

/**
 * Where the device was on most of its days: each side reaches as far as all but
 * RARE_DAYS of the driven days stayed within, and the usual place is inside. Days
 * count, not length, so one long trip does not widen the frame and a place driven
 * to on many days does not get cut.
 */
function mainBounds(
	ways: readonly Way[],
	starts: readonly number[],
	usual: [number, number] | null
): Bounds | null {
	const days = new Map<string, Bounds>();
	ways.forEach((way, i) => {
		const day = isoLocal(new Date(starts[i] * 1000));
		let box = days.get(day) ?? null;
		for (const p of way) box = extend(box, p);
		if (box) days.set(day, box);
	});
	if (!days.size) return null;
	const left = Math.floor(days.size * RARE_DAYS);
	/** The edge of `corner` (0 south west, 1 north east) on `axis` over the days. */
	const edge = (corner: 0 | 1, axis: 0 | 1) => {
		const v = [...days.values()].map((b) => b[corner][axis]).sort((a, b) => a - b);
		return v[corner ? v.length - 1 - left : left];
	};
	const box: Bounds = [
		[edge(0, 0), edge(0, 1)],
		[edge(1, 0), edge(1, 1)]
	];
	return usual ? extend(box, usual) : box;
}

/**
 * What a review's ways can be fitted to: everything, and the main area where
 * everything reaches clearly further; null without ways.
 */
export function framesOf(
	ways: readonly Way[],
	starts: readonly number[],
	usual: [number, number] | null
): { all: Bounds; main: Bounds | null } | null {
	const all = boundsOf(ways);
	const main = mainBounds(ways, starts, usual);
	if (!all || !main) return null;
	const size = (b: Bounds) => Math.max((b[1][0] - b[0][0]) * 0.7, b[1][1] - b[0][1]);
	return { all, main: size(all) > 1.3 * size(main) ? main : null };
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
