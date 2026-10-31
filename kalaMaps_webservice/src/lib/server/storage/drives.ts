/**
 * Drives — the trip list behind /statistics/drives. Trips are Pulse's
 * (queryPulseTrips: gap-split, movement-gated runs over km_pruned at full
 * detail); this module adds the long-range day timeline that picks the window,
 * and the engine figures an OBD tracker reports alongside.
 *
 * LAZY LOADING. The page reads one bounded window at a time, newest first, and
 * asks for the next as the list scrolls. A trip that crosses a window edge must
 * come back whole and exactly once, so the read is padded by EDGE_PAD_S on
 * both sides and only trips STARTING inside [from, to) are kept: the window
 * below owns a trip that started before `from`, and a trip that runs past `to`
 * is still complete. A run longer than the pad without one TRIP_GAP_S silence
 * comes back cut at the pad edge; `cut` marks it.
 */

import { kmQueryLong } from './kalamapsDb';
import { queryPulseTrips, TRIP_GAP_S, type PulseTrip } from './pulse';

/** Padding around a list window, seconds. */
const EDGE_PAD_S = 6 * 3600;

/**
 * Tier the timeline counts. 7 = points the 128 m distance decimation kept, so a
 * day's count follows the ground covered and ignores dwell beads, while a trip
 * past Pulse's MIN_TRIP_M still leaves a point: the page skips days with none
 * when it pages back through a range. Activity for the strip, not a distance.
 */
const TIMELINE_TIER = 7;

export type Drive = PulseTrip & { cut: boolean };

/** Index-only scan of km_pruned_d_idx (server_id, deviceid, d_log2, fixtime). */
const TIMELINE_SQL = `
	SELECT to_char(((fixtime AT TIME ZONE 'UTC') AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS day,
	       count(*)::int AS n
	FROM km_pruned
	WHERE server_id = $2 AND deviceid = $3 AND d_log2 >= ${TIMELINE_TIER}
	GROUP BY 1
	ORDER BY 1`;

/** [local day, tier-9 point count] for every day the device has any. */
export async function queryDriveTimeline(
	timeZone: string,
	serverId: string,
	deviceId: number
): Promise<[string, number][]> {
	const r = await kmQueryLong<{ day: string; n: number }>(TIMELINE_SQL, [
		timeZone,
		serverId,
		deviceId
	]);
	return r.rows.map((row) => [String(row.day), Number(row.n)]);
}

/** Trips STARTING in [from, to), newest first; see the header for the padding. */
export async function queryDrives(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<Drive[]> {
	const padFrom = new Date(from.getTime() - EDGE_PAD_S * 1000);
	const padTo = new Date(to.getTime() + EDGE_PAD_S * 1000);
	const trips = await queryPulseTrips(timeZone, serverId, deviceId, padFrom, padTo);
	// Ended within one trip gap of a padded edge in the past: the run may go on.
	const edge = padTo.getTime() <= Date.now() ? padTo.getTime() - TRIP_GAP_S * 1000 : Infinity;
	const drives = trips
		.filter((t) => t.startedAt >= from.getTime() && t.startedAt < to.getTime())
		.map((t) => ({ ...t, cut: t.endedAt > edge }))
		.reverse();
	return drives;
}

/** Engine channels a drive chart can draw, in display order. */
export const SERIES_KEYS = [
	['rpm', 'io36'],
	['coolant', 'io32'],
	['throttle', 'io41'],
	['load', 'io31'],
	['fuelRate', 'io60'],
	['volts', 'power']
] as const;
export type SeriesKey = 'kmh' | (typeof SERIES_KEYS)[number][0];

/**
 * Every pruned row of one window as columns: t (epoch ms), kmh, and each engine
 * channel the rows carry (null where a row lacks it). All tiers, so the chart
 * keeps the drive's extremes.
 */
export async function queryDriveSeries(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<Partial<Record<'t' | SeriesKey, (number | null)[]>>> {
	const cols = SERIES_KEYS.map(([k, a]) => `(a->>'${a}')::float8 AS "${k}"`).join(', ');
	const r = await kmQueryLong<Record<string, number | null>>(
		`SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t,
		        round((COALESCE(speed, 0) * 1.852)::numeric, 1)::float8 AS kmh, ${cols}
		 FROM (SELECT fixtime, speed, attributes::jsonb AS a FROM km_pruned
		       WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3 AND fixtime <= $4) s
		 ORDER BY t`,
		[serverId, deviceId, from.toISOString(), to.toISOString()]
	);
	const out: Partial<Record<'t' | SeriesKey, (number | null)[]>> = {
		t: r.rows.map((row) => Number(row.t)),
		kmh: r.rows.map((row) => row.kmh)
	};
	for (const [k] of SERIES_KEYS) {
		const col = r.rows.map((row) => row[k]);
		if (col.some((v) => v !== null)) out[k] = col;
	}
	return out;
}
