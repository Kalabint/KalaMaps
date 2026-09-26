/**
 * Splitting a position track into trips, on the client.
 *
 * The Pulse page already knows each trip's [startedAt, endedAt] from
 * /api/pulse. What it needs for the map is the GEOMETRY of those trips, and
 * the geometry already has an owner: /api/trip-replay/<id> serves a bounded
 * window off the same km_pruned LOD pyramid the rest of the app draws from.
 * So the map is one fetch of the day and a split, not a per-trip query and not
 * a second trip-splitting implementation in SQL.
 *
 * The split rule is the same 15-minute gap the SQL, pointRoute.ts and the
 * /extent walk use, deliberately: one rule, so a run boundary on the map is
 * always a trip boundary in the list.
 *
 * One input condition this depends on: the incoming track must be at a tier
 * fine enough that real inter-fix gaps survive. The LOD query is zoom-driven,
 * and at an overview zoom a 13.5-hour window comes back as 27 points — too
 * coarse to split (a 22-minute trip is 6 points), and the pairing below then
 * matches the wrong runs. Callers must fetch a trip-detail tier, not an
 * overview one.
 */
import type { TrackPoint } from '$lib/utils/follow/trackLod';

/** A gap this long ends a trip. Must match TRIP_GAP_S in the pulse SQL. */
export const TRIP_GAP_MS = 15 * 60 * 1000;

export interface TripRun {
	/** Start instant, epoch ms. */
	startedAt: number;
	/** End instant, epoch ms. */
	endedAt: number;
	points: TrackPoint[];
}

/**
 * Break an ascending track into runs separated by a silence of at least
 * `gapMs`. Consecutive positions are joined, so a run is a contiguous slice
 * and the boundary fixes belong to the run they start/finish.
 *
 * A run of a single point is kept: dwell beads are real rows and the caller's
 * movement gate decides whether they count, not this function.
 */
export function splitRuns(positions: TrackPoint[], gapMs = TRIP_GAP_MS): TripRun[] {
	const runs: TripRun[] = [];
	let current: TrackPoint[] = [];
	const flush = () => {
		if (!current.length) return;
		runs.push({
			startedAt: current[0].ts,
			endedAt: current[current.length - 1].ts,
			points: current
		});
		current = [];
	};
	for (let i = 0; i < positions.length; i++) {
		if (i > 0 && positions[i].ts - positions[i - 1].ts >= gapMs) flush();
		current.push(positions[i]);
	}
	flush();
	return runs;
}

/**
 * The runs that correspond to trips the server reported, in trip order.
 *
 * Matching is by start instant: a run and a trip are the same thing cut the
 * same way, so each trip claims the run starting at (or just after) its
 * recorded start. Runs with no trip are dwell beads and are dropped — the map
 * shows the trips the list shows, never a parking session as a track.
 *
 * `trips` need only carry `startedAt`/`endedAt`, so this works on the row
 * straight from /api/pulse and on a test literal alike.
 */
export function runsForTrips<T extends { startedAt: number; endedAt: number }>(
	positions: TrackPoint[],
	trips: readonly T[],
	gapMs = TRIP_GAP_MS
): { trip: T; run: TripRun }[] {
	const runs = splitRuns(positions, gapMs);
	const taken = new Set<number>();
	const out: { trip: T; run: TripRun }[] = [];
	for (const trip of trips) {
		// First unclaimed run at or after the trip's start. A run that begins
		// before it is a different trip's tail; one that begins much later is
		// this trip's coarse-LOD start, which the LOD query rounds to the tier.
		let best = -1;
		for (let i = 0; i < runs.length; i++) {
			if (taken.has(i)) continue;
			if (runs[i].startedAt < trip.startedAt) continue;
			if (best === -1 || runs[i].startedAt < runs[best].startedAt) best = i;
		}
		if (best === -1) continue;
		taken.add(best);
		out.push({ trip, run: runs[best] });
	}
	return out;
}
