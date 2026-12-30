import { error, type RequestEvent } from '@sveltejs/kit';
import { fileStream, streamDeviceGpx } from '$lib/server/deviceExport';
import { exportDevice } from '$lib/server/exportDevice';

/** A device's name as a file name: without what a file system refuses. */
const fileName = (name: string): string =>
	name
		// eslint-disable-next-line no-control-regex
		.replace(/[\x00-\x1F\x7F\\/:*?"<>|]/g, '-')
		.replace(/^[. ]+|[. ]+$/g, '');

/**
 * GET /api/devices/[id]/export?serverId=…&points=all|thinned
 *
 * The device's stored positions as a GPX file, what the delete dialog offers before they
 * go: all of them (`all`, the default; where raw positions are gone, the thinned ones
 * stand in) or km_pruned alone (`thinned`). Admin only.
 */
export async function GET(event: RequestEvent) {
	const { ref, name } = await exportDevice(event);
	const points = event.url.searchParams.get('points') ?? 'all';
	if (points !== 'all' && points !== 'thinned') throw error(400, 'points is all or thinned');
	const thinned = points === 'thinned';

	const base = fileName(name) || `device-${ref.serverId}-${ref.deviceId}`;
	const file = `${base} - ${thinned ? 'thinned' : 'all positions'}.gpx`;
	const stream = fileStream((write) =>
		streamDeviceGpx(
			ref.serverId,
			ref.deviceId,
			name || `${ref.serverId}:${ref.deviceId}`,
			thinned,
			write
		)
	);
	return new Response(stream, {
		headers: {
			'content-type': 'application/gpx+xml; charset=utf-8',
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file)}`
		}
	});
}
