/**
 * One device's stays of a period, for the places page: the drives are those of
 * finished days, kept (keptTrips), the stays those of shared/stays.
 */
import { PLACE_PERIODS, type PlacePeriod, type StayRow } from '$lib/shared/foundPlaces';
import { staysOf } from '$lib/shared/stays';
import { STOP_S, TRIP_GAP_S } from '$lib/shared/trips';
import { queryTripRows } from './keptTrips';
import { firstFix } from './review';

const DAY_MS = 86_400_000;
/** Drives read before the period, so that a stay over its start has an arrival. */
const LEAD_DAYS = 31;

export async function queryPlaceStays(
	serverId: string,
	deviceId: number,
	period: PlacePeriod,
	now: number = Date.now()
): Promise<StayRow[]> {
	const since = await firstFix(serverId, deviceId);
	if (!since) return [];
	const days = PLACE_PERIODS[period];
	// Whole days, so that a day's requests ask for the same parts.
	const start = days === null ? null : (Math.floor(now / DAY_MS) - days) * DAY_MS;
	const from = start ?? since.getTime();
	const read = start === null ? from : Math.max(since.getTime(), start - LEAD_DAYS * DAY_MS);
	const trips = await queryTripRows(serverId, deviceId, new Date(read), new Date(now));
	const stays = staysOf(
		trips.map((t) => ({
			startedAt: t.started_at,
			endedAt: t.ended_at,
			ends: [
				[t.start_lon, t.start_lat],
				[t.end_lon, t.end_lat]
			]
		})),
		{ from, end: now + 1, now },
		TRIP_GAP_S * 1000
	);
	// A halt shorter than a rest is no place: a tracker with ignition cuts a drive
	// at a traffic light. One of unknown length stays.
	return stays
		.filter((s) => s.lengthS === null || s.lengthS >= STOP_S)
		.map((s) => [s.at[0], s.at[1], s.arrived, s.left, s.insideS, s.drive]);
}
