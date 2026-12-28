/**
 * Queries behind the Pulse "about you" tiles (lib/utils/pulseRoutine.ts has the
 * maths). Two reads: the device's hour rows from km_device_hour_cells (the
 * rollup that makes months affordable; km_pruned would not) and its trips from
 * PULSE_TRIPS_SQL, the one definition of a trip, over the range plus the 56-day
 * baseline before it.
 */

import { kmQueryLong } from './kalamapsDb';
import {
	PULSE_JIT_ABOVE_COST,
	PULSE_TRIPS_SQL,
	SPEED_ACC_M,
	TRIP_GAP_S,
	isoDate,
	pulseWindowBounds,
	zonedMidnight
} from './pulse';
import { shiftDay } from '$lib/utils/pulseWindow';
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

/** Trip reads that are running, by device and window. */
const reading = new Map<string, Promise<RoutineTrip[]>>();

/**
 * Trips in [from, to) with their start and end points. The routine tiles and the
 * places map ask for the same window as the page opens: who asks while it is
 * read shares the read, nothing is kept after it.
 */
export function queryRoutineTrips(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<RoutineTrip[]> {
	const key = `${serverId}|${deviceId}|${from.getTime()}|${to.getTime()}`;
	let trips = reading.get(key);
	if (!trips) {
		trips = readTrips(serverId, deviceId, from, to).finally(() => reading.delete(key));
		reading.set(key, trips);
	}
	return trips;
}

async function readTrips(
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
 * The windows every Pulse routine query shares. W = `days` local days ending
 * today (the page's range), B = the 56 days before it. Exact local midnights for
 * the labels behind the instants, so B and the history start land on day
 * boundaries in `timeZone`, not by whole-day arithmetic across a DST change.
 */
export function routineWindows(timeZone: string, days: number, now: Date) {
	const bounds = pulseWindowBounds(timeZone, days, now);
	const zonedDay = (offset: number): Date =>
		zonedMidnight(timeZone, shiftDay(timeZone, bounds.firstDay, offset)) ??
		new Date(bounds.from.getTime() + offset * DAY_MS);
	return {
		/** W: [bounds.from, bounds.to). */
		bounds,
		/** B: [baselineStart, bounds.from). */
		baselineStart: zonedDay(-B_DAYS),
		/** Hour rows reach this far back for the usual range's earlier weeks. */
		historyStart: zonedDay(-HISTORY_DAYS)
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
