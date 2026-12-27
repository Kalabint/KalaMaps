import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { appendImport } from '$lib/server/trackImport';
import { IMPORT_BATCH, IMPORT_KEY } from '$lib/shared/trackImport';

/** POST /api/devices/import/[id]  { key, fixes: ImportRow[] }. Repeating a batch adds nothing. */
export async function POST(event: RequestEvent) {
	requireAdmin(event.locals);
	const deviceId = Number(event.params.id);
	const body = await event.request.json().catch(() => null);
	const key = typeof body?.key === 'string' ? body.key : '';
	const fixes: unknown = body?.fixes;
	if (!Number.isSafeInteger(deviceId) || !IMPORT_KEY.test(key)) throw error(400, 'bad request');
	if (!Array.isArray(fixes) || fixes.length > IMPORT_BATCH) throw error(400, 'bad batch');

	const r = await appendImport(deviceId, key, fixes);
	if (r === 'missing') throw error(404, 'This import no longer exists');
	if (r === 'closed') throw error(409, 'This import takes no more positions');
	return json({ ok: true, ...r });
}
