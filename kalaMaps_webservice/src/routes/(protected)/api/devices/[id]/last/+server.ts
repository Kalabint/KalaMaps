import { json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceIdParam } from '$lib/server/security/permissions';
import { queryLastFix } from '$lib/server/storage/lastFix';

/**
 * GET /api/devices/[id]/last[?server=]
 *
 * The device's newest stored fix (queryLastFix), `fix` null when it has none.
 * `server` is needed only when several of the caller's servers carry the id.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceIdParam(event);

	const fix = await queryLastFix(serverId, deviceId);
	return json({
		serverId,
		deviceId,
		fix: fix && { ...fix, ageS: Math.max(0, Math.round((Date.now() - fix.ts) / 1000)) }
	});
}
