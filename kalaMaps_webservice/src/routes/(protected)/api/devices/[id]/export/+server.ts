import { error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { streamPrunedExport, type ExportFormat } from '$lib/server/deviceExport';

/**
 * GET /api/devices/[id]/export?serverId=…&format=gpx|csv
 *
 * Streams the device's thinned positions (km_pruned, ordered by fix time) as a GPX or
 * CSV file — the download the delete dialog offers before the archive goes. Admin only.
 * The file is streamed a batch at a time, never built in memory. 409 when the device
 * is unknown or already deleted: an export of nothing would read as an empty file.
 */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	const serverId = event.url.searchParams.get('serverId');
	if (!serverId) throw error(400, 'Query must include serverId');
	const format = event.url.searchParams.get('format') ?? 'gpx';
	if (format !== 'gpx' && format !== 'csv') throw error(400, "format must be 'gpx' | 'csv'");

	const exists = await kmQuery('SELECT 1 FROM km_devices WHERE server_id = $1 AND device_id = $2', [
		serverId,
		id
	]);
	if (exists.rowCount === 0) throw error(409, 'No such device (unknown or already deleted)');

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			streamPrunedExport(serverId, id, format as ExportFormat, (chunk) => {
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
			'content-type':
				format === 'gpx' ? 'application/gpx+xml; charset=utf-8' : 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="device-${serverId}-${id}.${format}"`
		}
	});
}
