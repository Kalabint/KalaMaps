/**
 * The newest stored fix of one device: the loader's buffer (km_positions, at the
 * live edge) and, for a device whose rows have rolled out of it, the archive
 * (km_pruned).
 */
import { kmQuery } from './kalamapsDb';

export interface LastFix {
	/** Epoch ms. */
	ts: number;
	lat: number;
	lon: number;
	/** null where the tracker sent none, as are course, altitude and accuracy. */
	speedKmh: number | null;
	courseDeg: number | null;
	altitudeM: number | null;
	accuracyM: number | null;
}

interface Row {
	ts: number;
	lat: number;
	lon: number;
	speed_kmh: number | null;
	course: number | null;
	altitude: number | null;
	accuracy: number | null;
}

const cols = (lat: string, lon: string) => `
	(extract(epoch FROM fixtime) * 1000)::float8 AS ts, ${lat}::float8 AS lat, ${lon}::float8 AS lon,
	(speed * 1.852)::float8 AS speed_kmh, course::float8 AS course,
	altitude::float8 AS altitude, accuracy::float8 AS accuracy`;

// (0,0) is a placeholder, never a fix (as in the track queries).
const RAW_SQL = `SELECT ${cols('lat', 'lon')} FROM km_positions
	WHERE server_id = $1 AND deviceid = $2 AND is_spike IS DISTINCT FROM true
	  AND NOT (lat = 0 AND lon = 0)
	ORDER BY fixtime DESC LIMIT 1`;
const PRUNED_SQL = `SELECT ${cols('ST_Y(geom)', 'ST_X(geom)')} FROM km_pruned
	WHERE server_id = $1 AND deviceid = $2 AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
	ORDER BY fixtime DESC LIMIT 1`;

// A tracker without satellites goes on reporting the place it held. The row limit
// sits inside, so that a long stay in a garage cannot read the whole table.
const SAT_LOOKBACK_ROWS = 20_000;
const SAT_SQL = `SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS ts FROM (
	  SELECT fixtime, attributes FROM km_positions
	  WHERE server_id = $1 AND deviceid = $2 AND is_spike IS DISTINCT FROM true
	    AND NOT (lat = 0 AND lon = 0)
	  ORDER BY fixtime DESC LIMIT ${SAT_LOOKBACK_ROWS}) s
	WHERE COALESCE((attributes::json->>'sat')::numeric > 0, true)
	ORDER BY fixtime DESC LIMIT 1`;

/** Epoch ms of the newest buffered fix that is not a report without satellites. */
export async function querySatelliteTime(
	serverId: string,
	deviceId: number
): Promise<number | null> {
	return (await kmQuery<{ ts: number }>(SAT_SQL, [serverId, deviceId])).rows[0]?.ts ?? null;
}

export async function queryLastFix(serverId: string, deviceId: number): Promise<LastFix | null> {
	const params = [serverId, deviceId];
	const row =
		(await kmQuery<Row>(RAW_SQL, params)).rows[0] ??
		(await kmQuery<Row>(PRUNED_SQL, params)).rows[0];
	if (!row) return null;
	return {
		ts: row.ts,
		lat: row.lat,
		lon: row.lon,
		speedKmh: row.speed_kmh,
		courseDeg: row.course,
		altitudeM: row.altitude,
		accuracyM: row.accuracy
	};
}
