import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { createPhone, serverId } from '$lib/server/osmand';
import { audit } from '$lib/server/security/audit';
import { phoneNameError, phoneUniqueIdError } from '$lib/shared/phoneFields';

/**
 * POST /api/devices/phone  { name, uniqueId }
 *
 * Admin adds a phone for the OsmAnd receiver: the device row is created already enabled
 * (default coverage window; processing stays opt-in). 409 when the uniqueId exists on the
 * OsmAnd server, including a pending auto-registered one: that one is enabled under
 * Settings > Devices, so this never silently takes over an existing row.
 */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	const name = typeof body?.name === 'string' ? body.name.trim() : '';
	const uniqueId = typeof body?.uniqueId === 'string' ? body.uniqueId : '';
	const bad = phoneNameError(name) ?? phoneUniqueIdError(uniqueId);
	if (bad) throw error(400, bad);

	const created = await createPhone(name, uniqueId);
	if (!created) throw error(409, 'A device with this identifier already exists');
	const sid = serverId();
	await audit(admin, 'phone-add', `device:${sid}:${created.deviceId}`, { name, uniqueId });
	return json(
		{ ok: true, serverId: sid, deviceId: created.deviceId, name, uniqueId },
		{ status: 201 }
	);
}
