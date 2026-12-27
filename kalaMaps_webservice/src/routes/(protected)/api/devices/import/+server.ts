import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { createImportDevice } from '$lib/server/trackImport';
import { audit } from '$lib/server/security/audit';
import { phoneNameError } from '$lib/shared/phoneFields';

/** POST /api/devices/import  { name }: a new device for imported track files. */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	const name = typeof body?.name === 'string' ? body.name.trim() : '';
	const bad = phoneNameError(name);
	if (bad) throw error(400, bad);

	const device = await createImportDevice(name);
	await audit(admin, 'import-device', `device:${device.serverId}:${device.deviceId}`, { name });
	return json({ ok: true, ...device }, { status: 201 });
}
