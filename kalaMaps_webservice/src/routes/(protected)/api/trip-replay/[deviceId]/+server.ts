import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import pg from 'pg';
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';

const pool = new pg.Pool(dbConfig);

const MAX_POINTS = 100_000;

export async function GET(event: RequestEvent) {
	const { params, url, locals } = event;

	const deviceId = parseInt(params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device ID');

	// Verify device belongs to this user
	const authorizedIds: number[] = (locals as any).authorizedDeviceIds ?? [];
	if (authorizedIds.length > 0 && !authorizedIds.includes(deviceId)) {
		throw error(403, 'Not authorised for this device');
	}

	const fromParam = url.searchParams.get('from');
	const toParam = url.searchParams.get('to');
	if (!fromParam || !toParam) throw error(400, 'from and to are required');

	const from = new Date(fromParam);
	const to = new Date(toParam);
	if (isNaN(from.getTime()) || isNaN(to.getTime())) throw error(400, 'Invalid date range');
	if (to.getTime() - from.getTime() > 30 * 24 * 3600 * 1000)
		throw error(400, 'Range must be ≤ 30 days');

	const sql = `
		SELECT
			EXTRACT(EPOCH FROM fixtime)::bigint * 1000  AS ts,
			latitude::float                             AS lat,
			longitude::float                            AS lng,
			COALESCE(speed, 0)::float                   AS speed,
			COALESCE(course, 0)::float                  AS course,
			COALESCE(altitude, 0)::float                AS alt
		FROM tc_positions
		WHERE deviceid = $1
		  AND fixtime >= $2::timestamptz
		  AND fixtime <= $3::timestamptz
		ORDER BY fixtime
		LIMIT $4
	`;

	const client = await pool.connect();
	try {
		const result = await client.query(sql, [deviceId, from.toISOString(), to.toISOString(), MAX_POINTS]);
		logger.debug(`Trip replay: ${result.rows.length} points for device ${deviceId}`);
		return new Response(JSON.stringify(result.rows), {
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'private, max-age=60'
			}
		});
	} catch (err: any) {
		logger.error('Trip replay query error', { error: err.message });
		throw error(500, 'Failed to load trip data');
	} finally {
		client.release();
	}
}
