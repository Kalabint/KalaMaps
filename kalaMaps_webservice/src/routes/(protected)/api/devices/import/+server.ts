import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { createImport } from '$lib/server/trackImport';
import { audit } from '$lib/server/security/audit';
import { phoneNameError } from '$lib/shared/phoneFields';
import { IMPORT_KEY } from '$lib/shared/trackImport';

/**
 * POST /api/devices/import  { name, key }
 *
 * Admin starts an import of track files: a new device of its own, or the unfinished one
 * of the same files (`key`).
 */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	const name = typeof body?.name === 'string' ? body.name.trim() : '';
	const key = typeof body?.key === 'string' ? body.key : '';
	const bad = phoneNameError(name);
	if (bad) throw error(400, bad);
	if (!IMPORT_KEY.test(key)) throw error(400, 'bad key');

	const device = await createImport(name, key);
	if (!device.resumed)
		await audit(admin, 'import-start', `device:${device.serverId}:${device.deviceId}`, { name });
	return json({ ok: true, ...device }, { status: device.resumed ? 200 : 201 });
}
