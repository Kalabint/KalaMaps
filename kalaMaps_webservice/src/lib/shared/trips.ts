/**
 * What makes a stretch of fixes a trip rather than a place: one owner for the
 * server's drive segmentation (pulse.ts, behind /api/drives) and the client's
 * live drive state (liveDelta.ts).
 */
import { haversineM } from '$lib/utils/flybyCorridor';

export interface DriveRules {
	/** A silence this long ends a trip, seconds. */
	tripGapS: number;
	/** How far from its start a run has to get to count as a trip, metres. */
	minTripM: number;
	/** Standing at a place this long counts as parked, seconds. */
	stopS: number;
}

export const DEFAULT_DRIVE_RULES: Readonly<DriveRules> = {
	tripGapS: 15 * 60,
	minTripM: 200,
	stopS: 5 * 60
};

/*
 * The rules in force: the settings webservice.trip_gap_min, min_trip_m and stop_min. The
 * server sets them from the database (server/driveRules.ts), pages from the layout's data.
 * Live bindings: read them where they are used, never into a constant.
 */

/** A silence this long ends a trip. */
export let TRIP_GAP_S = DEFAULT_DRIVE_RULES.tripGapS;

/**
 * A run only counts as a trip if one of its fixes lies this far from where it
 * started (its first fix that is not a dwell bead). Path length and speed both
 * fail at a fixed place: a phone indoors drifts 300-1,000 m of path in an hour
 * without leaving a 50 m radius, and wakes with single speed spikes. Over 30
 * days a phone had 69 of 130 such runs under 200 m from their start, around a
 * dwell point, and 2 between 200 and 400 m.
 */
export let MIN_TRIP_EXTENT_M = DEFAULT_DRIVE_RULES.minTripM;

/**
 * A device that has stayed within MIN_TRIP_EXTENT_M of where it is for this long
 * is standing, not driving: the live delta stops (liveDelta.ts) and the device
 * card says since when it is parked (parked.ts).
 */
export let STOP_S = DEFAULT_DRIVE_RULES.stopS;

export const driveRules = (): DriveRules => ({
	tripGapS: TRIP_GAP_S,
	minTripM: MIN_TRIP_EXTENT_M,
	stopS: STOP_S
});

export function setDriveRules(rules: DriveRules): void {
	TRIP_GAP_S = rules.tripGapS;
	MIN_TRIP_EXTENT_M = rules.minTripM;
	// A stand longer than the silence that ends a trip would never end a drive.
	STOP_S = Math.min(rules.stopS, rules.tripGapS);
}

/**
 * Whether the car drove on between two fixes `seconds` apart: within a trip they
 * belong together, however far apart (a tunnel). Wild fixes are the despiker's
 * to remove: a bound on the speed over the chord also cuts a tracker that holds
 * its position in a tunnel and jumps at the far end.
 *
 * The statistics keep the passes through such holes by a rule of their own, in
 * SQL, fixed at 15 minutes whatever TRIP_GAP_S is: km_h3_jumps_set
 * (future_position_stats/ingestor.sql).
 */
export const droveOn = (seconds: number) => seconds <= TRIP_GAP_S;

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
