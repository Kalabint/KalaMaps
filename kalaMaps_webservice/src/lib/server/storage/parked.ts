/**
 * Since when a device has stood where it is. The place is its newest stored fix;
 * it arrived with the first fix after the last one that lay farther off than a
 * trip has to go (MIN_TRIP_EXTENT_M). Distance, not reported speed: a phone
 * lying still drifts and reports speeds, a parked tracker sends few fixes.
 *
 * Both tables are walked backwards on their (server, device, fixtime) index:
 * km_positions first (the live edge), km_pruned for what has rolled out of it.
 */
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import { kmQueryLong } from './kalamapsDb';
import { queryLastFix, type LastFix } from './lastFix';
import { MOVING_KMH } from './pulse';

export interface Parked {
	/** Epoch ms of the arrival. */
	since: number;
	lat: number;
	lon: number;
}

// $1 server, $2 device, $3 lon and $4 lat of the place, $5 metres.
const RAW = `FROM km_positions
	WHERE server_id = $1 AND deviceid = $2 AND is_spike IS DISTINCT FROM true
	  AND NOT (lat = 0 AND lon = 0)`;
const PRUNED = `FROM km_pruned
	WHERE server_id = $1 AND deviceid = $2 AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)`;
const PLACE = 'ST_SetSRID(ST_MakePoint($3, $4), 4326)';

/** No row when no stored fix lies farther off: it has stood since before them. */
export const ARRIVAL_SQL = `
	WITH left_it AS MATERIALIZED (
		SELECT COALESCE(
			(SELECT fixtime ${RAW}
			   AND ST_DistanceSphere(ST_SetSRID(ST_MakePoint(lon, lat), 4326), ${PLACE}) > $5
			 ORDER BY fixtime DESC LIMIT 1),
			(SELECT fixtime ${PRUNED}
			   AND ST_DistanceSphere(geom, ${PLACE}) > $5
			 ORDER BY fixtime DESC LIMIT 1)
		) AS t
	)
	SELECT (extract(epoch FROM LEAST(
		(SELECT min(fixtime) ${RAW} AND fixtime > left_it.t),
		(SELECT min(fixtime) ${PRUNED} AND fixtime > left_it.t)
	)) * 1000)::float8 AS since
	FROM left_it
	WHERE left_it.t IS NOT NULL`;

/**
 * Whether the arrival at `since` shows a standstill: STOP_S old, and either the
 * fixes there span that long or the newest one is at rest (a tracker that fell
 * silent at speed is not parked).
 */
export function standsSince(since: number, last: LastFix, now: number): boolean {
	const stopMs = STOP_S * 1000;
	if (now - since < stopMs) return false;
	return last.ts - since >= stopMs || last.speedKmh === null || last.speedKmh < MOVING_KMH;
}

export interface ParkedAnswer {
	parked: Parked | null;
	/** Arrived less than STOP_S ago: not parked. False with `parked` null means the positions do not tell. */
	moving: boolean;
}

export async function queryParked(serverId: string, deviceId: number): Promise<ParkedAnswer> {
	const unknown = { parked: null, moving: false };
	const last = await queryLastFix(serverId, deviceId);
	if (!last) return unknown;
	const r = await kmQueryLong<{ since: number | null }>(ARRIVAL_SQL, [
		serverId,
		deviceId,
		last.lon,
		last.lat,
		MIN_TRIP_EXTENT_M
	]);
	const since = r.rows[0]?.since;
	if (since == null) return unknown;
	const now = Date.now();
	if (!standsSince(since, last, now)) return { parked: null, moving: now - since < STOP_S * 1000 };
	return { parked: { since: Math.round(since), lat: last.lat, lon: last.lon }, moving: false };
}
