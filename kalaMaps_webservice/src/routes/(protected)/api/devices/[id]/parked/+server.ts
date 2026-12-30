import { json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceIdParam } from '$lib/server/security/permissions';
import { queryParked } from '$lib/server/storage/parked';

/**
 * GET /api/devices/[id]/parked[?server=]
 *
 * Since when the device has stood where its newest stored fix is (queryParked),
 * `parked` null while it moves (`moving`) or when the stored positions do not tell.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceIdParam(event);
	return json({ serverId, deviceId, ...(await queryParked(serverId, deviceId)) });
}
