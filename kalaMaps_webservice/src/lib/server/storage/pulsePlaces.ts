/**
 * Queries behind the Pulse places map: the same windows and reads as the routine
 * tiles (W = the range's local days ending today, B = the 56 days before it),
 * with hour rows and trips both over [B start, W end).
 */

import { computePlaces, type PulsePlaces } from '$lib/utils/pulsePlaces';
import { W_DAYS } from '$lib/utils/pulseRoutine';
import { isoDate, queryPulseNewGround } from './pulse';
import { localHourFn, queryRoutineHours, queryRoutineTrips, routineWindows } from './pulseRoutine';

export async function queryPulsePlaces(
	serverId: string,
	deviceId: number,
	timeZone: string,
	days: number = W_DAYS,
	now: Date = new Date()
): Promise<PulsePlaces> {
	const { bounds, baselineStart } = routineWindows(timeZone, days, now);
	const [rows, trips, ground] = await Promise.all([
		queryRoutineHours(serverId, deviceId, baselineStart, bounds.to),
		queryRoutineTrips(serverId, deviceId, baselineStart, bounds.to),
		queryPulseNewGround(serverId, deviceId, timeZone, isoDate(timeZone, now), days)
	]);
	const places = computePlaces(
		rows,
		trips,
		[bounds.from.getTime(), bounds.to.getTime()],
		[baselineStart.getTime(), bounds.from.getTime()],
		localHourFn(timeZone)
	);
	return { ...places, ...ground };
}
