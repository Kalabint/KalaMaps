import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { act, addPiece, finishUpload } from '$lib/server/trackImport';
import { audit } from '$lib/server/security/audit';
import { PIECE_BYTES, type FileAction } from '$lib/shared/trackImport';

function fileId(event: RequestEvent): number {
	const id = Number(event.params.id);
	if (!Number.isSafeInteger(id)) throw error(400, 'bad file');
	return id;
}

/** PUT /api/devices/import/files/[id]?at=<byte offset>: one piece of the gzipped file. */
export async function PUT(event: RequestEvent) {
	requireAdmin(event.locals);
	const id = fileId(event);
	const at = Number(event.url.searchParams.get('at'));
	const data = Buffer.from(await event.request.arrayBuffer());
	if (!Number.isSafeInteger(at) || at < 0 || !data.length || data.length > PIECE_BYTES)
		throw error(400, 'bad piece');
	const r = await addPiece(id, at, data);
	if (r !== true) throw error(r.status, r.error);
	return json({ ok: true });
}

const ACTIONS = ['finish', 'go', 'retry', 'remove', 'discard'];

/**
 * POST /api/devices/import/files/[id]  { action }
 *
 * `finish` ends the upload (the loader then checks the file), `go` loads a checked one,
 * `retry` checks a failed one again, `remove` takes its rows out, `discard` drops the file.
 */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = fileId(event);
	const action = (await event.request.json().catch(() => null))?.action;
	if (!ACTIONS.includes(action)) throw error(400, 'bad action');
	const r = action === 'finish' ? await finishUpload(id) : await act(id, action as FileAction);
	if (r !== true && 'error' in r) throw error(r.status, r.error);
	await audit(admin, `import-${action}`, `file:${id}`);
	return json({ ok: true, ...(r === true ? {} : r) });
}
