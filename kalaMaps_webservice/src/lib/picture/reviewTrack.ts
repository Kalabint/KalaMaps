/**
 * The geometry of a review's ways, for the map on the page and for the picture:
 * how often each place was driven and where the device was on most days. Pure functions.
 */
import type { TrackPoint } from '$lib/utils/follow/trackLod';
import { droveOn } from '$lib/shared/trips';
import { isoLocal } from '$lib/utils/dateLabels';

/** [lon, lat] */
export type Way = [number, number][];

const M_LAT = 110_540;
const mLon = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

/** The ways of a track, one per unbroken run, and the epoch second each begins. */
export interface Ways {
	ways: Way[];
	starts: number[];
}

/** Between these a silent step was driven, m/s: less is a stand, more a flight. */
const DRIVEN_MPS = [5, 70];
const DRIVEN_MAX_M = 100_000;

/**
 * Broken between drives. Points `metres` apart on a coarse tier can be further
 * apart in time than a drive's silence, so a silent step of a driven pace holds.
 */
export function waysOf(points: readonly TrackPoint[], metres: number): Ways {
	const ways: Way[] = [];
	const starts: number[] = [];
	let way: Way = [];
	let start = 0;
	const end = () => {
		// A single point draws no line.
		if (way.length < 2) return;
		ways.push(way);
		starts.push(start);
	};
	let prev: TrackPoint | null = null;
	for (const p of points) {
		const at: Way[number] = [p.lng, p.lat];
		let broken = !prev;
		if (prev && !droveOn((p.ts - prev.ts) / 1000)) {
			const far = apart([prev.lng, prev.lat], at);
			const pace = far / ((p.ts - prev.ts) / 1000);
			broken = !(
				far > metres &&
				far < DRIVEN_MAX_M &&
				pace > DRIVEN_MPS[0] &&
				pace < DRIVEN_MPS[1]
			);
		}
		if (broken) {
			end();
			way = [];
			start = Math.round(p.ts / 1000);
		}
		way.push(at);
		prev = p;
	}
	end();
	return { ways, starts };
}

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
 * Places are counted on a grid no finer than this: the points of the same road
 * differ by the tier's error, and a finer grid would call it two roads.
 */
const COUNT_MIN_M = 120;

/**
 * The ways cut into pieces by how many of them pass each place: a grid of
 * `cellM`, each way counted once per cell, the classes on a log scale up to the
 * busiest. A stretch from one cell to the next is drawn once, so a commute is one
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
	const grid = (m: number) => {
		const sx = m / mLon(lat0);
		const sy = m / M_LAT;
		return { sx, sy, key: (p: Way[number]) => `${Math.floor(p[0] / sx)},${Math.floor(p[1] / sy)}` };
	};
	const drawnOn = grid(cellM);
	const tally = grid(Math.max(COUNT_MIN_M, cellM));
	type Cells = Map<string, { n: number; last: number }>;
	/** Adds `ways` to `seen`; `first` numbers them apart from those before. */
	const count = (seen: Cells, ways: readonly Way[], first: number) =>
		ways.forEach((way, k) => {
			const id = first + k;
			for (let i = 1; i < way.length; i++) {
				const [a, b] = [way[i - 1], way[i]];
				// Half a cell apart or closer, and even: the midpoint, which gives the
				// stretch its class, is among them.
				const across = Math.max(Math.abs(b[0] - a[0]) / tally.sx, Math.abs(b[1] - a[1]) / tally.sy);
				const steps = 2 * Math.max(1, Math.ceil(across));
				for (let j = 0; j <= steps; j++) {
					const f = j / steps;
					const c = tally.key([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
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
	const levelAt = (p: Way[number]) => {
		const n = reached.get(tally.key(p))?.n ?? 1;
		return Math.min(LEVELS - 1, Math.floor((Math.log(n) / Math.log(top)) * LEVELS));
	};

	// Each way as the cells it goes through, with one spot per cell for all ways:
	// whatever is left out as drawn already, what stays ends where that one passes,
	// so a way is a line at any cell size.
	const spots = new Map<string, Way[number]>();
	/** Cells a line leaves or reaches. */
	const linked = new Set<string>();
	const chains = groups.map((ways) =>
		ways.map((way) => {
			const keys: string[] = [];
			/** Where the way crossed into each cell. */
			const entries: Way = [];
			way.forEach((p, i) => {
				const k = drawnOn.key(p);
				if (k === keys[keys.length - 1]) return;
				if (!spots.has(k)) spots.set(k, p);
				const from = way[Math.max(0, i - 1)];
				keys.push(k);
				entries.push([(from[0] + p[0]) / 2, (from[1] + p[1]) / 2]);
			});
			if (keys.length > 1) for (const k of keys) linked.add(k);
			return { keys, entries };
		})
	);

	id = 0;
	return groups.map((ways, g) => {
		if (reached !== whole) count(reached, ways, id);
		id += ways.length;
		const out: Way[][] = Array.from({ length: LEVELS }, () => []);
		const drawn = new Set<string>();
		for (const { keys, entries } of chains[g]) {
			// All within one cell and nothing passes: a spot says it was there.
			if (keys.length === 1 && !linked.has(keys[0]) && !drawn.has(keys[0])) {
				const at = spots.get(keys[0])!;
				drawn.add(keys[0]);
				out[levelAt(at)].push([at, [at[0] + 1e-6, at[1]]]);
			}
			let piece: Way = [];
			let level = -1;
			const flush = () => {
				if (piece.length > 1) out[level].push(piece);
				piece = [];
			};
			for (let i = 1; i < keys.length; i++) {
				const [a, b] = [keys[i - 1], keys[i]];
				const pair = a < b ? `${a};${b}` : `${b};${a}`;
				if (drawn.has(pair)) {
					flush();
					continue;
				}
				drawn.add(pair);
				const l = levelAt(entries[i]);
				if (l !== level) flush();
				level = l;
				if (!piece.length) piece.push(spots.get(a)!);
				piece.push(spots.get(b)!);
			}
			flush();
		}
		return out;
	});
}

/** The map zoom at which `bounds` fill a picture, 1080 px wide. */
export function frameZoom(bounds: Bounds): number {
	const [[w, s], [e, n]] = bounds;
	const lat = (s + n) / 2;
	const span = Math.max((e - w) * mLon(lat), (n - s) * M_LAT, 1000);
	return Math.log2((mLon(lat) * 360 * 1080) / (512 * span));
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
