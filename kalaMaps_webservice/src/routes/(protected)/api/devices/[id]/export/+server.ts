import { error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { streamPrunedExport } from '$lib/server/deviceExport';

/** A device's name as a file name: without what a file system refuses. */
const fileName = (name: string): string =>
	name
		// eslint-disable-next-line no-control-regex
		.replace(/[\x00-\x1F\x7F\\/:*?"<>|]/g, '-')
		.replace(/^[. ]+|[. ]+$/g, '');

/**
 * GET /api/devices/[id]/export?serverId=…
 *
 * Streams the device's thinned positions (km_pruned, ordered by fix time) as a GPX
 * file: the download the delete dialog offers before the archive goes. Admin only.
 * The file is streamed a batch at a time, never built in memory. 409 when the device
 * is unknown or already deleted: an export of nothing would read as an empty file.
 */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	const serverId = event.url.searchParams.get('serverId');
	if (!serverId) throw error(400, 'Query must include serverId');

	const found = await kmQuery(
		'SELECT name FROM km_devices WHERE server_id = $1 AND device_id = $2',
		[serverId, id]
	);
	if (found.rowCount === 0) throw error(409, 'No such device (unknown or already deleted)');
	const name = (found.rows[0] as { name: string }).name.trim();
	const file = `${fileName(name) || `device-${serverId}-${id}`}.gpx`;

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			streamPrunedExport(serverId, id, name || `${serverId}:${id}`, (chunk) => {
				controller.enqueue(encoder.encode(chunk));
			})
				.then(() => controller.close())
				.catch((err: unknown) =>
					controller.error(err instanceof Error ? err : new Error(String(err)))
				);
		}
	});
	return new Response(stream, {
		headers: {
			'content-type': 'application/gpx+xml; charset=utf-8',
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file)}`
		}
	});
}
