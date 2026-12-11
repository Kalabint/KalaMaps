import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { createPhone, serverId } from '$lib/server/osmand';
import { audit } from '$lib/server/security/audit';

const UNIQUE_ID = /^[A-Za-z0-9._-]{1,64}$/;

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
	if (name.length < 1 || name.length > 100) throw error(400, 'Name must be 1-100 characters');
	if (!UNIQUE_ID.test(uniqueId))
		throw error(400, 'Identifier must be 1-64 characters of letters, digits, . _ -');

	const created = await createPhone(name, uniqueId);
	if (!created) throw error(409, 'A device with this identifier already exists');
	const sid = serverId();
	await audit(admin, 'phone-add', `device:${sid}:${created.deviceId}`, { name, uniqueId });
	return json(
		{ ok: true, serverId: sid, deviceId: created.deviceId, name, uniqueId },
		{ status: 201 }
	);
}
