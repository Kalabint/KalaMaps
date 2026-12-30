/**
 * Queries behind the Pulse "about you" tiles (lib/utils/pulseRoutine.ts has the
 * maths). Two reads: the device's hour rows from km_device_hour_cells (the
 * rollup that makes months affordable; km_pruned would not) and its trips from
 * keptTrips.ts over the range plus the 56-day baseline before it.
 */

import { kmQueryLong } from './kalamapsDb';
import { queryTripRows } from './keptTrips';
import { isoDate, localHourFn, routineWindows } from '$lib/utils/pulseWindow';
import {
	computeRoutine,
	W_DAYS,
	type HourRow,
	type PulseRoutine,
	type RoutineTrip
} from '$lib/utils/pulseRoutine';

/** Hour rows in [from, to): UTC hour start (epoch ms) and its res-9 cells. */
export async function queryRoutineHours(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<HourRow[]> {
	const r = await kmQueryLong<{ t: number; cells: string[] }>(
		`SELECT (extract(epoch FROM day::timestamp AT TIME ZONE 'UTC') * 1000)::float8 + hod * 3600000 AS t,
		        cells
		 FROM km_device_hour_cells
		 WHERE server_id = $1 AND deviceid = $2
		   AND day >= ($3::timestamptz AT TIME ZONE 'UTC')::date
		   AND day <= ($4::timestamptz AT TIME ZONE 'UTC')::date
		   AND n_cells > 0`,
		[serverId, deviceId, from.toISOString(), to.toISOString()]
	);
	const f = from.getTime();
	const e = to.getTime();
	return r.rows
		.map((row) => ({ t: Number(row.t), cells: row.cells.map(String) }))
		.filter((row) => row.t >= f && row.t < e);
}

/** Trips in [from, to) with their start and end points (keptTrips.ts). */
export async function queryRoutineTrips(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<RoutineTrip[]> {
	const rows = await queryTripRows(serverId, deviceId, from, to);
	return rows.map((row) => ({
		startedAt: row.started_at,
		distanceM: row.distance_m,
		startLon: row.start_lon,
		startLat: row.start_lat,
		endLon: row.end_lon,
		endLat: row.end_lat
	}));
}

/** The local time of day (0..24, fractional) an instant falls at, in `timeZone`. */
export function localClockFn(timeZone: string): (t: number) => number {
	const fmt = new Intl.DateTimeFormat('en-GB', {
		timeZone,
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
	return (t) => {
		const [h, m] = fmt.format(new Date(t)).split(':').map(Number);
		return (h % 24) + m / 60;
	};
}

/**
 * The five tiles for one device. W = `days` local days ending today (the page's
 * range), B = the 56 days before it; the hour rows reach deep enough for the
 * usual range's earlier weeks as well.
 */
export async function queryPulseRoutine(
	serverId: string,
	deviceId: number,
	timeZone: string,
	days: number = W_DAYS,
	now: Date = new Date()
): Promise<PulseRoutine> {
	const { bounds, baselineStart, historyStart } = routineWindows(timeZone, days, now);
	const [rows, trips] = await Promise.all([
		queryRoutineHours(serverId, deviceId, historyStart, bounds.to),
		queryRoutineTrips(serverId, deviceId, baselineStart, bounds.to)
	]);
	return computeRoutine(
		rows,
		trips,
		[bounds.from.getTime(), bounds.to.getTime()],
		[baselineStart.getTime(), bounds.from.getTime()],
		localHourFn(timeZone),
		(t) => isoDate(timeZone, new Date(t)),
		localClockFn(timeZone)
	);
}
