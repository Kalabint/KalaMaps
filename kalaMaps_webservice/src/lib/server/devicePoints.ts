// Stored positions per device for Settings > Stored data. km_positions can be a very large
// table, so nothing here counts a large device: its share comes from the planner's
// statistics (pg_stats' most common deviceid values) times the table's row estimate.
// The rest are small and are counted down the device index, up to a bound.
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { estimateRows, tableStatRow, type BackfillProgress } from '$lib/server/status';
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
import { logger } from '$lib/logger';
import type { DevicePoints, PointCount } from '$lib/utils/pointCount';

export const POINT_COUNT_BOUND = 200_000;
const TTL_MS = 60_000;

type KmTable = 'km_positions' | 'km_pruned';

// keyed by the set of devices asked for, so viewers with other grants do not share
const cache = new Map<string, { at: number; result: Promise<Map<string, DevicePoints>> }>();
let failing = false;

/** Each device's row count in one table, keyed by deviceRefKey. */
async function tableCounts(
	table: KmTable,
	devices: DeviceRef[],
	sharedIds: Set<number>
): Promise<Map<string, PointCount>> {
	const [stats, stat] = await Promise.all([
		kmQuery<{ ids: (string | number)[] | null; freqs: number[] | null }>(
			`SELECT most_common_vals::text::bigint[] AS ids, most_common_freqs AS freqs
			 FROM pg_stats
			 WHERE schemaname = 'public' AND tablename = $1 AND attname = 'deviceid'`,
			[table]
		),
		tableStatRow(table)
	]);
	const rows = stat ? estimateRows(stat) : 0;
	const { ids, freqs } = stats.rows[0] ?? {};
	const share = new Map((ids ?? []).map((id, i) => [Number(id), freqs?.[i] ?? 0]));

	const counts = new Map<string, PointCount>();
	const uncounted: DeviceRef[] = [];
	for (const d of devices) {
		// pg_stats knows deviceid only: an id on two servers is one entry for both
		const n = sharedIds.has(d.deviceId) ? 0 : Math.round((share.get(d.deviceId) ?? 0) * rows);
		if (n > 0) counts.set(deviceRefKey(d), { n, kind: 'estimate' });
		else uncounted.push(d);
	}
	if (uncounted.length === 0) return counts;

	// ORDER BY fixtime keeps the plan on the (server_id, deviceid, fixtime) index
	const r = await kmQuery<{ server_id: string; deviceid: string; n: string }>(
		`SELECT d.server_id, d.deviceid,
		        (SELECT count(*) FROM (SELECT 1 FROM ${table} p
		           WHERE p.server_id = d.server_id AND p.deviceid = d.deviceid
		           ORDER BY p.fixtime LIMIT $3) bounded) AS n
		 FROM unnest($1::text[], $2::bigint[]) AS d(server_id, deviceid)`,
		[uncounted.map((d) => d.serverId), uncounted.map((d) => d.deviceId), POINT_COUNT_BOUND]
	);
	for (const row of r.rows) {
		const n = Number(row.n);
		counts.set(deviceRefKey({ serverId: row.server_id, deviceId: Number(row.deviceid) }), {
			n,
			kind: n >= POINT_COUNT_BOUND ? 'atLeast' : 'exact'
		});
	}
	return counts;
}

async function readPoints(devices: DeviceRef[]): Promise<Map<string, DevicePoints>> {
	const seen = new Set<number>();
	const shared = new Set<number>();
	for (const d of devices) (seen.has(d.deviceId) ? shared : seen).add(d.deviceId);
	try {
		const [raw, kept] = await Promise.all([
			tableCounts('km_positions', devices, shared),
			tableCounts('km_pruned', devices, shared)
		]);
		const none: PointCount = { n: 0, kind: 'exact' };
		failing = false;
		return new Map(
			devices.map((d) => {
				const key = deviceRefKey(d);
				return [key, { raw: raw.get(key) ?? none, kept: kept.get(key) ?? none }];
			})
		);
	} catch (err) {
		// once, until a read succeeds again: the page polls every few seconds
		if (!failing) {
			logger.warn('devicePoints failed', {
				message: err instanceof Error ? err.message : String(err)
			});
		}
		failing = true;
		return new Map();
	}
}

/** Stored positions of the given devices, read at most once a minute; empty on failure. */
export function devicePoints(devices: DeviceRef[]): Promise<Map<string, DevicePoints>> {
	if (devices.length === 0) return Promise.resolve(new Map());
	const now = Date.now();
	for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);
	const key = devices.map(deviceRefKey).sort().join(',');
	let hit = cache.get(key);
	// the promise is cached, so polls arriving during a read wait for that one
	if (!hit) cache.set(key, (hit = { at: now, result: readPoints(devices) }));
	return hit.result;
}

/** The progress feed with each listed device's points; it is returned as is without them. */
export async function withDevicePoints(progress: BackfillProgress): Promise<BackfillProgress> {
	const points = await devicePoints(progress.devices);
	return {
		...progress,
		devices: progress.devices.map((d) => ({ ...d, points: points.get(deviceRefKey(d)) }))
	};
}
