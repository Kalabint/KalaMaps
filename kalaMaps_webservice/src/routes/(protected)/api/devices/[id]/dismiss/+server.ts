import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { dismissPhone } from '$lib/server/osmand';
import { audit } from '$lib/server/security/audit';

/**
 * POST /api/devices/[id]/dismiss  { serverId }
 *
 * Admin removes a pending OsmAnd device that never stored data (clears junk left by
 * auto-registration). 409 for anything else: an enabled device, a non-OsmAnd device, or
 * one with km_positions / km_pruned rows or a fix time. The archive is never touched.
 */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	const body = await event.request.json().catch(() => null);
	const serverId = typeof body?.serverId === 'string' ? body.serverId : null;
	if (!serverId) throw error(400, 'Body must include serverId');

	const r = await dismissPhone(id, serverId);
	if (r === 'missing') throw error(404, 'No such device');
	if (r === 'refused')
		throw error(409, 'Only a pending OsmAnd device that never stored data can be dismissed');
	await audit(admin, 'phone-dismiss', `device:${serverId}:${id}`, {
		name: r.name,
		uniqueId: r.uniqueId
	});
	return json({ ok: true });
}
