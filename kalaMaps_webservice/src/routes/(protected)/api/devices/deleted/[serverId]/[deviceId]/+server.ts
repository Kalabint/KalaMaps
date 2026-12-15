import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { removeDeletedMarker } from '$lib/server/devices';
import { audit } from '$lib/server/security/audit';

/**
 * DELETE /api/devices/deleted/[serverId]/[deviceId]
 *
 * Lift a deleted-device marker: the next Traccar sync (or OsmAnd auto-registration)
 * may bring the device back, as a new disabled one. Admin only. 404 when no marker
 * exists for the pair; 409 while the marker's purge is still running (the device's
 * rows have not all gone, so lifting now would re-import it into a half-deleted one).
 */
export async function DELETE(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const serverId = event.params.serverId!;
	const deviceId = parseInt(event.params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device id');

	const lifted = await removeDeletedMarker(serverId, deviceId);
	if (lifted === 'absent') throw error(404, 'No such deleted-device marker');
	if (lifted === 'purging') throw error(409, 'Device is still being removed');
	await audit(admin, 'device-delete-undo', `device:${serverId}:${deviceId}`);
	return json({ ok: true });
}
