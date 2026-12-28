/**
 * Queries behind the Pulse places map: the same windows as the routine tiles
 * (W = the range's local days ending today, B = the 56 days before it), with
 * trips over [B start, W end).
 */

import { computePlaces, type PulsePlaces } from '$lib/utils/pulsePlaces';
import { W_DAYS } from '$lib/utils/pulseRoutine';
import { isoDate, queryPulseNewGround } from './pulse';
import { localHourFn, queryRoutineTrips, routineWindows } from './pulseRoutine';

export async function queryPulsePlaces(
	serverId: string,
	deviceId: number,
	timeZone: string,
	days: number = W_DAYS,
	now: Date = new Date()
): Promise<PulsePlaces> {
	const { bounds, baselineStart } = routineWindows(timeZone, days, now);
	const [trips, ground] = await Promise.all([
		queryRoutineTrips(serverId, deviceId, baselineStart, bounds.to),
		queryPulseNewGround(serverId, deviceId, timeZone, isoDate(timeZone, now), days)
	]);
	const places = computePlaces(
		trips,
		[bounds.from.getTime(), bounds.to.getTime()],
		[baselineStart.getTime(), bounds.from.getTime()],
		localHourFn(timeZone)
	);
	return { places, ...ground };
}
