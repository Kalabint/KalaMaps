import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { queryLodTrack } from '$lib/server/storage/kalamapsDb';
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

	try {
		// Shared LOD track query (km_pruned pyramid) — same path as /tripshare track.
		const { positions, level, detail } = await queryLodTrack(
			match.serverId,
			deviceId,
			from,
			to,
			isNaN(zoom) ? 14 : zoom
		);
		logger.debug(
			`Trip replay: ${positions.length} pts for ${match.serverId}/${deviceId} from km_pruned (lod<=${level}, zoom ${zoom})`
		);
		return json(
			{
				metadata: {
					layer: `km_pruned (lod<=${level})`,
					detail,
					pointCount: positions.length
				},
				positions
			},
			{
				headers: { 'Cache-Control': 'private, max-age=60' }
			}
		);
	} catch (err) {
		logger.error('Trip replay query error', {
			error: err instanceof Error ? err.message : String(err)
		});
		throw error(500, 'Failed to load trip data');
	}
}
