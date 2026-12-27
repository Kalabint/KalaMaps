import { error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { originalFile } from '$lib/server/trackImport';

/** GET /api/devices/import/files/[id]/original: the file as it was chosen. */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	const id = Number(event.params.id);
	const file = Number.isSafeInteger(id) ? await originalFile(id) : null;
	if (!file) throw error(404, 'This file is not in the list any more');
	return new Response(new Uint8Array(file.data), {
		headers: {
			// never shown in the browser: the file is whatever was uploaded
			'Content-Type': 'application/octet-stream',
			'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
			'X-Content-Type-Options': 'nosniff'
		}
	});
}
