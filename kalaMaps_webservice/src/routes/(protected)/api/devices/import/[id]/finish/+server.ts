import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { finishImport } from '$lib/server/trackImport';
import { audit } from '$lib/server/security/audit';
import { IMPORT_KEY } from '$lib/shared/trackImport';

/** POST /api/devices/import/[id]/finish  { key }. No batch is taken afterwards. */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const deviceId = Number(event.params.id);
	const body = await event.request.json().catch(() => null);
	const key = typeof body?.key === 'string' ? body.key : '';
	if (!Number.isSafeInteger(deviceId) || !IMPORT_KEY.test(key)) throw error(400, 'bad request');

	const r = await finishImport(deviceId, key);
	if (r === 'missing') throw error(404, 'This import no longer exists');
	if (r === 'closed') throw error(409, 'This import is already finished');
	await audit(admin, 'import-finish', `device:${r.serverId}:${r.deviceId}`);
	return json({ ok: true, ...r });
}
