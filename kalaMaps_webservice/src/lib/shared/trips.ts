/**
 * What makes a stretch of fixes a trip rather than a place: one owner for the
 * server's drive segmentation (pulse.ts, behind /api/drives) and the client's
 * live drive state (liveDelta.ts).
 */

/**
 * A run only counts as a trip if one of its fixes lies this far from where it
 * started (its first fix that is not a dwell bead). Path length and speed both
 * fail at a fixed place: a phone indoors drifts 300-1,000 m of path in an hour
 * without leaving a 50 m radius, and wakes with single speed spikes. Over 30
 * days a phone had 69 of 130 such runs under 200 m from their start, around a
 * dwell point, and 2 between 200 and 400 m.
 */
export const MIN_TRIP_EXTENT_M = 200;
