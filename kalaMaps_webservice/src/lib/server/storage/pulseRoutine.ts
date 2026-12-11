/**
 * Queries behind the Pulse "about you" tiles (lib/utils/pulseRoutine.ts has the
 * maths). Two reads: the device's hour rows from km_device_hour_cells (the
 * rollup that makes 119 days affordable; km_pruned would not) and its trips
 * over 63 days from PULSE_TRIPS_SQL, the one definition of a trip.
 */

import { kmQueryLong } from './kalamapsDb';
import { PULSE_JIT_ABOVE_COST, PULSE_TRIPS_SQL, SPEED_ACC_M, TRIP_GAP_S } from './pulse';
import { MIN_TRIP_EXTENT_M } from '$lib/shared/trips';
import {
	computeRoutine,
	DAY_MS,
	HISTORY_DAYS,
	W_DAYS,
	B_DAYS,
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

/** Trips in [from, to) with their start and end points. */
export async function queryRoutineTrips(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<RoutineTrip[]> {
	const r = await kmQueryLong<{
		started_at: number;
		distance_m: number;
		start_lon: number;
		start_lat: number;
		end_lon: number;
		end_lat: number;
	}>(
		PULSE_TRIPS_SQL,
		[
			'UTC',
			serverId,
			[deviceId],
			from.toISOString(),
			to.toISOString(),
			TRIP_GAP_S,
			MIN_TRIP_EXTENT_M,
			SPEED_ACC_M
		],
		{ jitAboveCost: PULSE_JIT_ABOVE_COST }
	);
	return r.rows.map((row) => ({
		startedAt: Number(row.started_at),
		distanceM: Number(row.distance_m),
		startLon: Number(row.start_lon),
		startLat: Number(row.start_lat),
		endLon: Number(row.end_lon),
		endLat: Number(row.end_lat)
	}));
}

/** The hour of day (0..23) an instant falls in, in `timeZone`. */
export function localHourFn(timeZone: string): (t: number) => number {
	const fmt = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
	return (t) => Number(fmt.format(new Date(t))) % 24;
}

/** The five tiles for one device, W = [now - 7 d, now). */
export async function queryPulseRoutine(
	serverId: string,
	deviceId: number,
	timeZone: string,
	now: Date = new Date()
): Promise<PulseRoutine> {
	const t = now.getTime();
	const [rows, trips] = await Promise.all([
		queryRoutineHours(serverId, deviceId, new Date(t - HISTORY_DAYS * DAY_MS), now),
		queryRoutineTrips(serverId, deviceId, new Date(t - (W_DAYS + B_DAYS) * DAY_MS), now)
	]);
	return computeRoutine(rows, trips, t, localHourFn(timeZone));
}
