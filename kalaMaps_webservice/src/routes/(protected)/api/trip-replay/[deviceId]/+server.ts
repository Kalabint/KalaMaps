import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { kmQueryLong, resolvePrunedTier } from '$lib/server/storage/kalamapsDb';
import { authorizeDevices } from '$lib/server/security/permissions';

export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const deviceId = parseInt(params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device ID');
	// Optional ?server= qualifies the device. Without it we resolve to the first
	// authorized server carrying this id — deterministic, and it never merges two
	// servers' trajectories into one trip the way the old bare-deviceid query did.
	const serverId = url.searchParams.get('server');

	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason || 'Unauthorized');
	const allowed = authResult.allowedDevices ?? [];
	const match = serverId
		? allowed.find((d) => d.serverId === serverId && d.deviceId === deviceId)
		: allowed.find((d) => d.deviceId === deviceId);
	if (!match) throw error(403, 'Not authorised for this device');

	const fromParam = url.searchParams.get('from');
	const toParam = url.searchParams.get('to');
	if (!fromParam || !toParam) throw error(400, 'from and to are required');

	const from = new Date(fromParam);
	const to = new Date(toParam);
	if (isNaN(from.getTime()) || isNaN(to.getTime())) throw error(400, 'Invalid date range');

	const zoom = parseInt(url.searchParams.get('zoom') ?? '14');
	// Resolve the LOD level from km_tiers — the same zoom->level the map MVT uses.
	const { level, tolerance } = await resolvePrunedTier(isNaN(zoom) ? 14 : zoom, null);
	if (!Number.isInteger(level)) throw error(500, 'tier resolution failed');
	const detail = `${Math.round(tolerance)}m`;

	// km_pruned (kalamaps_db): a row shows at this zoom when its distance axis
	// qualifies (d_level <= level) — same predicate as the map MVT. level is a
	// validated integer, inlined to match the per-level partial indexes; the
	// (deviceid, d_level, fixtime) btree serves the device+range scan.
	// PLUS the range's true first/last fix are always included regardless of LOD:
	// at coarse levels (the overview load uses level 0) the real start/end fixes
	// have a high d_level and get dropped, which would start the overview/playhead
	// mid-trip and short the timeline. The two min/max subqueries hit the same index.
	const sql = `
		SELECT
			(EXTRACT(EPOCH FROM fixtime) * 1000)::float8  AS ts,
			ST_Y(geom)::float                             AS lat,
			ST_X(geom)::float                             AS lng,
			COALESCE(speed, 0)::float * 1.852             AS speed,
			COALESCE(course, 0)::float                    AS course,
			COALESCE(altitude, 0)::float                  AS alt
		FROM km_pruned
		WHERE server_id = $1
		  AND deviceid = $2
		  AND fixtime >= $3::timestamptz
		  AND fixtime <= $4::timestamptz
		  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		  AND (
		    d_level <= ${level}
		    OR fixtime = (SELECT min(fixtime) FROM km_pruned
		                  WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
		                    AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0))
		    OR fixtime = (SELECT max(fixtime) FROM km_pruned
		                  WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
		                    AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0))
		  )
		ORDER BY fixtime
	`;

	try {
		const result = await kmQueryLong(sql, [
			match.serverId,
			deviceId,
			from.toISOString(),
			to.toISOString()
		]);
		logger.debug(
			`Trip replay: ${result.rows.length} pts for ${match.serverId}/${deviceId} from km_pruned (lod<=${level}, zoom ${zoom})`
		);
		return json(
			{
				metadata: {
					layer: `km_pruned (lod<=${level})`,
					detail,
					pointCount: result.rows.length
				},
				positions: result.rows
			},
			{
				headers: { 'Cache-Control': 'private, max-age=60' }
			}
		);
	} catch (err) {
		logger.error('Trip replay query error', {
			error: err instanceof Error ? err.message : String(err),
			level
		});
		throw error(500, 'Failed to load trip data');
	}
}
