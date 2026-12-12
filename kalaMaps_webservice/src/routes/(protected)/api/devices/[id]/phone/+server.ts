import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { editPhone } from '$lib/server/osmand';
import { audit } from '$lib/server/security/audit';
import { phoneNameError, phoneUniqueIdError } from '$lib/shared/phoneFields';

/**
 * PATCH /api/devices/[id]/phone  { serverId, name?, uniqueId? }
 *
 * Admin renames an OsmAnd phone and/or changes its identifier. device_id stays, so the
 * stored data and grants follow. Only source='osmand' rows (Traccar's sync would overwrite
 * an edit there): 404 for none, 400 for a non-OsmAnd device. 409 when another row on the
 * server already has the identifier (pending auto-registered rows included). The phone
 * keeps sending the old identifier until it is re-provisioned: those fixes are refused, or with
 * osmand.auto_register on the old identifier re-registers as a pending device (Dismiss it, do
 * not enable it: that would split the phone's history).
 */
export async function PATCH(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	const body = await event.request.json().catch(() => null);
	const serverId = typeof body?.serverId === 'string' ? body.serverId : null;
	if (!serverId) throw error(400, 'Body must include serverId');
	const change: { name?: string; uniqueId?: string } = {};
	if (body.name !== undefined) {
		const name = typeof body.name === 'string' ? body.name.trim() : '';
		const bad = phoneNameError(name);
		if (bad) throw error(400, bad);
		change.name = name;
	}
	if (body.uniqueId !== undefined) {
		const uniqueId = typeof body.uniqueId === 'string' ? body.uniqueId : '';
		const bad = phoneUniqueIdError(uniqueId);
		if (bad) throw error(400, bad);
		change.uniqueId = uniqueId;
	}
	if (change.name === undefined && change.uniqueId === undefined)
		throw error(400, 'Body must include name or uniqueId');

	const r = await editPhone(id, serverId, change);
	if (r === 'missing') throw error(404, 'No such device');
	if (r === 'refused') throw error(400, 'Only an OsmAnd phone can be edited here');
	if (r === 'taken') throw error(409, 'A device with this identifier already exists');
	await audit(admin, 'phone-edit', `device:${serverId}:${id}`, {
		old: r.old,
		new: { name: r.name, uniqueId: r.uniqueId }
	});
	return json({ ok: true, serverId, deviceId: id, name: r.name, uniqueId: r.uniqueId });
}
