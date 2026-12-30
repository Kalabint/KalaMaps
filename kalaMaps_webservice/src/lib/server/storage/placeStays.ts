/**
 * One device's stays of a range, for the places page: the drives are those of
 * finished days, kept (keptTrips), the stays those of shared/stays.
 */
import type { StayRow } from '$lib/shared/foundPlaces';
import { staysOf } from '$lib/shared/stays';
import { STOP_S, TRIP_GAP_S } from '$lib/shared/trips';
import { queryTripRows } from './keptTrips';
import { firstFix, lastFix } from './review';

const DAY_MS = 86_400_000;
/** Drives read before the range, so that a stay over its start has an arrival. */
const LEAD_DAYS = 31;

export async function queryPlaceStays(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	now: number = Date.now()
): Promise<StayRow[]> {
	const [since, seen] = await Promise.all([
		firstFix(serverId, deviceId),
		lastFix(serverId, deviceId)
	]);
	if (!since || from.getTime() >= now) return [];
	const end = to.getTime();
	// Whole days, so that a day's requests ask for the same parts. Read up to now:
	// a stay over `to` ends with the next drive, however late that is.
	const read = Math.max(
		since.getTime(),
		(Math.floor(from.getTime() / DAY_MS) - LEAD_DAYS) * DAY_MS
	);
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
		{ from: from.getTime(), end, now, seen: seen?.getTime() ?? null },
		TRIP_GAP_S * 1000
	);
	// A halt shorter than a rest is no place: a tracker with ignition cuts a drive
	// at a traffic light. One of unknown length stays, and the running one is none.
	return stays
		.filter((s) => s.running || s.lengthS === null || s.lengthS >= STOP_S)
		.map((s) => [
			s.at[0],
			s.at[1],
			s.arrived,
			s.left,
			s.insideS,
			s.drive,
			s.until === null ? null : Math.min(s.until, end)
		]);
}
