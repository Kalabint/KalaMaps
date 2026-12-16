/**
 * Queries behind the Pulse places map: the same windows and reads as the routine
 * tiles (W = the range's local days ending today, B = the 56 days before it),
 * with hour rows and trips both over [B start, W end).
 */

import { computePlaces, type PulsePlaces } from '$lib/utils/pulsePlaces';
import { W_DAYS } from '$lib/utils/pulseRoutine';
import { localHourFn, queryRoutineHours, queryRoutineTrips, routineWindows } from './pulseRoutine';

export async function queryPulsePlaces(
	serverId: string,
	deviceId: number,
	timeZone: string,
	days: number = W_DAYS,
	now: Date = new Date()
): Promise<PulsePlaces> {
	const { bounds, baselineStart } = routineWindows(timeZone, days, now);
	const [rows, trips] = await Promise.all([
		queryRoutineHours(serverId, deviceId, baselineStart, bounds.to),
		queryRoutineTrips(serverId, deviceId, baselineStart, bounds.to)
	]);
	return computePlaces(
		rows,
		trips,
		[bounds.from.getTime(), bounds.to.getTime()],
		[baselineStart.getTime(), bounds.from.getTime()],
		localHourFn(timeZone)
	);
}
