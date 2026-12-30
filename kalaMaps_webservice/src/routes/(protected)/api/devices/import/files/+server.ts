import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listFiles, startUpload } from '$lib/server/trackImport';

/** GET /api/devices/import/files: every import file and where it stands. */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json({ files: await listFiles() });
}

/**
 * POST /api/devices/import/files  { serverId, deviceId, name }
 *
 * Opens the upload of one file for a device; its gzipped pieces go to files/[id].
 */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const body = await event.request.json().catch(() => null);
	const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 200) : '';
	if (!name || typeof body.serverId !== 'string' || !Number.isSafeInteger(body.deviceId))
		throw error(400, 'bad request');
	const device = { serverId: body.serverId, deviceId: body.deviceId };
	const id = await startUpload(device, name, admin.id);
	if (typeof id !== 'number') throw error(id.status, id.error);
	return json({ ok: true, id }, { status: 201 });
}
