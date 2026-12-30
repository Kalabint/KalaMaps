import { error, type RequestEvent } from '@sveltejs/kit';
import { gpxFileName } from '$lib/picture/share';
import { streamDriveGpx } from '$lib/server/deviceExport';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { kmQuery } from '$lib/server/storage/kalamapsDb';

/** Longest window one drive may span, hours. */
const MAX_SPAN_H = 72;

/**
 * GET /api/drives/export?device=&from=&to=&times=&speed=&height=&name=&other=
 *
 * This window of the device as a GPX file, every stored position of it. `times`,
 * `speed` and `height` are on unless 0; the device's name, in the file and leading
 * its name, only with `name=1`, the other stored values only with `other=1`.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const q = event.url.searchParams;
	const from = new Date(q.get('from') ?? '');
	const to = new Date(q.get('to') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || to < from) {
		throw error(400, 'from and to must be ISO times, from <= to');
	}
	if (to.getTime() - from.getTime() > MAX_SPAN_H * 3_600_000) {
		throw error(400, `span longer than ${MAX_SPAN_H} h`);
	}
	const parts = {
		times: q.get('times') !== '0',
		speed: q.get('speed') !== '0',
		height: q.get('height') !== '0',
		other: q.get('other') === '1'
	};
	let name: string | null = null;
	if (q.get('name') === '1') {
		const r = await kmQuery<{ name: string }>(
			'SELECT name FROM km_devices WHERE server_id = $1 AND device_id = $2',
			[serverId, deviceId]
		);
		name = r.rows[0]?.name ?? null;
	}

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			streamDriveGpx(serverId, deviceId, from, to, name, parts, (chunk) => {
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
			// A device's name may hold any letter, which a header carries only encoded.
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(gpxFileName(from.getTime(), [name ?? '']))}`,
			'cache-control': 'no-store'
		}
	});
}
