import { json, type RequestEvent } from '@sveltejs/kit';
import { exportFigures } from '$lib/server/deviceExport';
import { exportDevice } from '$lib/server/exportDevice';

/**
 * GET /api/devices/[id]/export/figures?serverId=…
 *
 * What the two exports of the device hold (ExportFigures), read by index. Admin only.
 */
export async function GET(event: RequestEvent) {
	const { ref, refs } = await exportDevice(event);
	return json(await exportFigures(ref, refs));
}
