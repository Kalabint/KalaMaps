/**
 * What makes a stretch of fixes a trip rather than a place: one owner for the
 * server's drive segmentation (pulse.ts, behind /api/drives) and the client's
 * live drive state (liveDelta.ts).
 */
import { haversineM } from '$lib/utils/flybyCorridor';

/** A silence this long ends a trip. */
export const TRIP_GAP_S = 15 * 60;

/**
 * Whether the car drove on between two fixes `seconds` apart: within a trip they
 * belong together, however far apart (a tunnel). Wild fixes are the despiker's
 * to remove: a bound on the speed over the chord also cuts a tracker that holds
 * its position in a tunnel and jumps at the far end.
 *
 * The statistics keep the passes through such holes by the same rule, in SQL:
 * km_h3_jumps_set (future_position_stats/ingestor.sql). Change both.
 */
export const droveOn = (seconds: number) => seconds <= TRIP_GAP_S;

/**
 * A run only counts as a trip if one of its fixes lies this far from where it
 * started (its first fix that is not a dwell bead). Path length and speed both
 * fail at a fixed place: a phone indoors drifts 300-1,000 m of path in an hour
 * without leaving a 50 m radius, and wakes with single speed spikes. Over 30
 * days a phone had 69 of 130 such runs under 200 m from their start, around a
 * dwell point, and 2 between 200 and 400 m.
 */
export const MIN_TRIP_EXTENT_M = 200;

/**
 * A device that has stayed within MIN_TRIP_EXTENT_M of where it is for this long
 * is standing, not driving: the live delta stops (liveDelta.ts) and the device
 * card says since when it is parked (parked.ts).
 */
export const STOP_S = 300;

/**
 * Whether the drive the fixes end in still goes on at `now`, by the two rules
 * above: not silent for a trip's gap, and farther than MIN_TRIP_EXTENT_M from
 * the last fix at some time within STOP_S of it. A track shorter than that
 * counts as going on.
 */
export function driveGoesOn(
	fixes: readonly { ts: number; lat: number; lng: number }[],
	now: number
): boolean {
	const last = fixes[fixes.length - 1];
	if (!last || !droveOn((now - last.ts) / 1000)) return false;
	for (let i = fixes.length - 2; i >= 0; i--) {
		const p = fixes[i];
		// The first fix this far back still counts: the way from it may lie within STOP_S.
		if (haversineM(p.lng, p.lat, last.lng, last.lat) > MIN_TRIP_EXTENT_M) return true;
		if (last.ts - p.ts >= STOP_S * 1000) return false;
	}
	return true;
}
