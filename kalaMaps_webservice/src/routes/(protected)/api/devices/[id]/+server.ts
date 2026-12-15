import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { deleteDevice } from '$lib/server/devices';
import { audit } from '$lib/server/security/audit';

/**
 * DELETE /api/devices/[id]  { serverId }
 *
 * Admin deletes a device for good: its registry row, access grants and share tokens go
 * in this short request, its queued/running jobs are cancelled, and a marker (purged_at
 * NULL) keeps a Traccar device out of the next sync while Traccar still has it. The
 * device's km_positions / km_pruned rows are purged afterwards by the loader's
 * reconcile_deleted; the marker records that (see the km_deleted_devices schema). 409
 * when the device is unknown or already deleted. The download the dialog offers first
 * is GET /api/devices/[id]/export. The audit row records the per-table counts.
 */
export async function DELETE(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	const body = await event.request.json().catch(() => null);
	const serverId = typeof body?.serverId === 'string' ? body.serverId : null;
	if (!serverId) throw error(400, 'Body must include serverId');

	const r = await deleteDevice(serverId, id, { id: admin.id });
	if (r === null) throw error(409, 'No such device (unknown or already deleted)');
	await audit(admin, 'device-delete', `device:${serverId}:${id}`, {
		name: r.name,
		source: r.source,
		deleted: r.deleted,
		purge: r.purge
	});
	return json({ ok: true, deleted: r.deleted, purge: r.purge });
}
