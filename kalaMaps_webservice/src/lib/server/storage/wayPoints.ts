import type { LodTrackPoint } from './kalamapsDb';

/**
 * Playback drives the icon and the dial at an even pace from one point to the next,
 * so a stop between two points kept for the line alone turns into a slow creep.
 *
 * Tolerance in metres between the way driven and that even pace. At 4 m the 32 m
 * level gains 2 to 3 % more points. Against the raw rows, in stops inside drives, the
 * dial shows over 5 km/h in 86 % of the standing time with the level's points alone;
 * with the added points in 3 % where the archive holds the edges of stands (pruner),
 * in 58 % where it does not.
 */
export const WAY_TOLERANCE_M = 4;

/**
 * `kept` plus those points of `rest` that hold the timing, ascending by ts, at most
 * `cap` of them unless `kept` alone is longer. Both inputs ascend by ts; a ts
 * present in both is taken from `kept`.
 *
 * Douglas-Peucker over time and way. The way comes from the reported speeds, not
 * from the places: the place of a standing car wanders.
 */
export function addWayPoints(
	kept: LodTrackPoint[],
	rest: LodTrackPoint[],
	cap: number
): LodTrackPoint[] {
	if (kept.length < 2 || rest.length === 0) return kept;

	// Points outside the first and last kept one lie between no pair: left out.
	const all: LodTrackPoint[] = [];
	const ends: number[] = []; // index of each kept point in `all`
	let j = 0;
	for (const k of kept) {
		for (; j < rest.length && rest[j].ts < k.ts; j++) {
			if (rest[j].ts !== all[all.length - 1]?.ts) all.push(rest[j]);
		}
		while (j < rest.length && rest[j].ts === k.ts) j++;
		ends.push(all.length);
		all.push(k);
	}

	const n = all.length;
	const time = new Float64Array(n);
	const way = new Float64Array(n); // metres since the first point
	for (let i = 0; i < n; i++) {
		time[i] = all[i].ts;
		// km/h times ms, over 3600, is metres.
		if (i > 0) {
			way[i] =
				way[i - 1] + ((all[i - 1].speed + all[i].speed) / 2) * ((time[i] - time[i - 1]) / 3600);
		}
	}

	const choose = (tolerance: number): LodTrackPoint[] => {
		const take = new Uint8Array(n);
		for (const e of ends) take[e] = 1;
		// Pairs of indices still to be checked; a stack, as a long window would
		// exhaust the call stack.
		const stack: number[] = [];
		for (let k = 1; k < ends.length; k++) stack.push(ends[k - 1], ends[k]);
		while (stack.length > 0) {
			const hi = stack.pop()!;
			const lo = stack.pop()!;
			const pace = (way[hi] - way[lo]) / (time[hi] - time[lo]);
			let worst = -1;
			let gap = tolerance;
			for (let i = lo + 1; i < hi; i++) {
				const d = Math.abs(way[i] - way[lo] - pace * (time[i] - time[lo]));
				if (d > gap) {
					gap = d;
					worst = i;
				}
			}
			if (worst < 0) continue;
			take[worst] = 1;
			stack.push(lo, worst, worst, hi);
		}
		return all.filter((_, i) => take[i] === 1);
	};

	for (let tolerance = WAY_TOLERANCE_M; ; tolerance *= 2) {
		const out = choose(tolerance);
		if (out.length <= cap || out.length === kept.length) return out;
	}
}
