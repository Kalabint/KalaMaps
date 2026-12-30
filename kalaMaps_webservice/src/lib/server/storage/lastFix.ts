/**
 * The newest stored fix of one device: the loader's buffer (km_positions, at the
 * live edge) and, for a device whose rows have rolled out of it, the archive
 * (km_pruned).
 */
import { kmQuery } from './kalamapsDb';
import { POWER_ATTRS, type StoredPower } from '$lib/shared/powerAttrs';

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

/** Rows looked back for attributes a device does not send in every fix. */
const RECENT_ROWS = 2000;

const recentSql = (table: string) => `SELECT DISTINCT ON (a.key) a.key, a.value,
	  (extract(epoch FROM s.fixtime) * 1000)::float8 AS at
	FROM (SELECT fixtime, attributes FROM ${table}
	  WHERE server_id = $1 AND deviceid = $2 ORDER BY fixtime DESC LIMIT ${RECENT_ROWS}) s
	CROSS JOIN LATERAL json_each(s.attributes::json) a
	WHERE json_typeof(a.value) <> 'null'
	ORDER BY a.key, s.fixtime DESC`;

/**
 * What the device's stored fixes of late hold, per key the newest value and its time:
 * the newest fix's own fields under Traccar's names, and every attribute of the newest
 * RECENT_ROWS rows, from the archive once the buffer has none.
 */
export async function queryRecentValues(
	serverId: string,
	deviceId: number
): Promise<Record<string, { value: unknown; at: number }>> {
	const params = [serverId, deviceId];
	type Attr = { key: string; value: unknown; at: number };
	let attrs = (await kmQuery<Attr>(recentSql('km_positions'), params)).rows;
	if (!attrs.length) attrs = (await kmQuery<Attr>(recentSql('km_pruned'), params)).rows;
	const out = Object.fromEntries(attrs.map((a) => [a.key, { value: a.value, at: a.at }]));
	const fix = await queryLastFix(serverId, deviceId);
	if (!fix) return out;
	const fields = {
		fixTime: new Date(fix.ts).toISOString(),
		latitude: fix.lat,
		longitude: fix.lon,
		speed: fix.speedKmh === null ? null : fix.speedKmh / 1.852,
		course: fix.courseDeg,
		altitude: fix.altitudeM,
		accuracy: fix.accuracyM
	};
	for (const [key, value] of Object.entries(fields))
		if (value !== null) out[key] = { value, at: fix.ts };
	return out;
}

// Per phone and attribute the newest of the newest RECENT_ROWS rows that name it, from the
// archive once the buffer has none. The text test ahead of the JSON one spares parsing.
const powerRows = (table: string) => `SELECT fixtime, attributes FROM ${table}
	WHERE server_id = d.server_id AND deviceid = d.device_id`;
const POWER_SQL = `SELECT d.server_id, d.device_id, k.key, v.value,
	  (extract(epoch FROM v.fixtime) * 1000)::float8 AS at
	FROM km_devices d
	CROSS JOIN unnest($1::text[]) k(key)
	CROSS JOIN LATERAL (
	  SELECT s.attributes::json -> k.key AS value, s.fixtime FROM (
	    (${powerRows('km_positions')} ORDER BY fixtime DESC LIMIT ${RECENT_ROWS})
	    UNION ALL
	    (${powerRows('km_pruned')} AND NOT EXISTS (${powerRows('km_positions')})
	     ORDER BY fixtime DESC LIMIT ${RECENT_ROWS})) s
	  WHERE strpos(s.attributes, '"' || k.key || '"') > 0
	    AND json_typeof(s.attributes::json -> k.key) <> 'null'
	  ORDER BY s.fixtime DESC LIMIT 1) v
	WHERE d.source = 'osmand' AND NOT d.disabled`;

/** The power readout of every phone that sends straight here, from its stored fixes. */
export async function queryStoredPower(): Promise<StoredPower[]> {
	const r = await kmQuery<{
		server_id: string;
		device_id: string;
		key: string;
		value: unknown;
		at: number;
	}>(POWER_SQL, [POWER_ATTRS.map(([attr]) => attr)]);
	const out = new Map<string, StoredPower>();
	for (const row of r.rows) {
		const id = `${row.server_id}:${row.device_id}`;
		let device = out.get(id);
		if (!device) {
			device = { serverId: row.server_id, deviceId: Number(row.device_id), values: {} };
			out.set(id, device);
		}
		device.values[row.key] = { value: row.value, at: row.at };
	}
	return [...out.values()];
}
