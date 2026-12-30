import { error, type RequestEvent } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { requireAdmin } from '$lib/server/security/permissions';
import type { DeviceRef } from '$lib/deviceRef';

/**
 * The device an export route is asked about, for admins: its name, and every device that
 * shares its id. 409 when it is unknown or already deleted: an export of nothing would
 * read as an empty file.
 */
export async function exportDevice(
	event: RequestEvent
): Promise<{ ref: DeviceRef; refs: DeviceRef[]; name: string }> {
	requireAdmin(event.locals);
	const deviceId = parseInt(event.params.id!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device id');
	const serverId = event.url.searchParams.get('serverId');
	if (!serverId) throw error(400, 'Query must include serverId');

	const found = await kmQuery<{ server_id: string; name: string }>(
		'SELECT server_id, name FROM km_devices WHERE device_id = $1',
		[deviceId]
	);
	const mine = found.rows.find((r) => r.server_id === serverId);
	if (!mine) throw error(409, 'No such device (unknown or already deleted)');
	return {
		ref: { serverId, deviceId },
		refs: found.rows.map((r) => ({ serverId: r.server_id, deviceId })),
		name: mine.name.trim()
	};
}
