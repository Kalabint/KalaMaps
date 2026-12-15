import { json, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listDeletedMarkers } from '$lib/server/devices';

/**
 * GET /api/devices/deleted
 *
 * The deleted-device markers: the (server, device) pairs the sync skips while the
 * source still has them, with when and by whom each was deleted. Admin only; a marker
 * is lifted with DELETE /api/devices/deleted/[serverId]/[deviceId].
 */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json({ deleted: await listDeletedMarkers() });
}
