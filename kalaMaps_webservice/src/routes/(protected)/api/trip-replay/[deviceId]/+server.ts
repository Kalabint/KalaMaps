import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { kalaMapsLayerConfig, traccarConfig } from '$lib/config';
import { logger } from '$lib/logger';
import { sessionCache } from '$lib/server/sessionCache';
import { pool } from '$lib/server/db';

function tableForZoom(zoom: number): string {
	for (const layer of kalaMapsLayerConfig) {
		if (zoom >= layer.minZoom && zoom < layer.maxZoom && layer.layerName !== 'tc_positions')
			return layer.layerName;
	}
	// Cap at finest pruned table — never serve raw tc_positions in trip replay
	return 'kalaMaps_8m_64min';
}

function detailLabel(tableName: string): string {
	return tableName.match(/_(\d+m)_/)?.[1] ?? 'raw';
}

export async function GET(event: RequestEvent) {
	const { params, url, locals } = event;

	const deviceId = parseInt(params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device ID');

	if (!locals.traccarToken) throw error(401, 'Unauthorized');
	const traccarToken = locals.traccarToken;

	const { data: cachedData, needsDeviceRefresh } = sessionCache.get(traccarToken);
	let authorizedIds: Set<number>;
	if (cachedData?.authorizedDeviceIds && !needsDeviceRefresh) {
		authorizedIds = new Set(cachedData.authorizedDeviceIds);
	} else {
		const resp = await event.fetch(`${traccarConfig.apiUrl}/devices`, {
			headers: { Authorization: `Bearer ${traccarToken}`, Accept: 'application/json' }
		});
		if (!resp.ok) throw error(403, 'Could not verify device authorization');
		const devices: { id: number }[] = await resp.json();
		const ids = devices.map((d) => d.id).filter((id) => typeof id === 'number');
		authorizedIds = new Set(ids);
		sessionCache.setDeviceIds(traccarToken, ids);
	}

	if (!authorizedIds.has(deviceId)) throw error(403, 'Not authorised for this device');

	const fromParam = url.searchParams.get('from');
	const toParam = url.searchParams.get('to');
	if (!fromParam || !toParam) throw error(400, 'from and to are required');

	const from = new Date(fromParam);
	const to = new Date(toParam);
	if (isNaN(from.getTime()) || isNaN(to.getTime())) throw error(400, 'Invalid date range');

	const zoom = parseInt(url.searchParams.get('zoom') ?? '14');
	const tableName = tableForZoom(isNaN(zoom) ? 14 : zoom);

	const sql = `
		SELECT
			(EXTRACT(EPOCH FROM fixtime) * 1000)::float8  AS ts,
			ST_Y(geom)::float                             AS lat,
			ST_X(geom)::float                             AS lng,
			COALESCE(speed, 0)::float * 1.852             AS speed,
			COALESCE(course, 0)::float                    AS course,
			COALESCE(altitude, 0)::float                  AS alt
		FROM "${tableName}"
		WHERE deviceid = $1
		  AND fixtime >= $2::timestamptz
		  AND fixtime <= $3::timestamptz
		  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		ORDER BY fixtime
	`;

	const client = await pool.connect();
	try {
		const result = await client.query(sql, [deviceId, from.toISOString(), to.toISOString()]);
		logger.debug(`Trip replay: ${result.rows.length} pts for device ${deviceId} from ${tableName} (zoom ${zoom})`);
		return json({
			metadata: {
				layer: tableName,
				detail: detailLabel(tableName),
				pointCount: result.rows.length
			},
			positions: result.rows
		}, {
			headers: { 'Cache-Control': 'private, max-age=60' }
		});
	} catch (err: any) {
		logger.error('Trip replay query error', { error: err.message, table: tableName });
		throw error(500, 'Failed to load trip data');
	} finally {
		client.release();
	}
}
