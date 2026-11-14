import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { MAX_WINDOW_D, queryVehicle } from '$lib/server/storage/vehicle';
import { sanitiseZone } from '$lib/utils/pulseWindow';

const DAY_MS = 86_400_000;

/**
 * GET /api/vehicle?device=&from=&to=[&tz=]
 *
 * OBD figures (queryVehicle) for the window [from, to): per local day in `tz`,
 * the refuels, and the device's latest known state. `from`/`to` are ISO
 * instants, at most MAX_WINDOW_D days apart (rounded, so a window of 60 local
 * days that crosses a DST change still fits). `obd` false: the device sends no
 * CAN data and no window was read.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const { from, to } = window(event.url);
	const tz = sanitiseZone(event.url.searchParams.get('tz'));
	return json(await queryVehicle(tz, serverId, deviceId, from, to));
}

function window(url: URL): { from: Date; to: Date } {
	const from = new Date(url.searchParams.get('from') ?? '');
	const to = new Date(url.searchParams.get('to') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || to <= from) {
		throw error(400, 'from and to must be ISO times, from < to');
	}
	if (Math.round((to.getTime() - from.getTime()) / DAY_MS) > MAX_WINDOW_D) {
		throw error(400, `window longer than ${MAX_WINDOW_D} days`);
	}
	return { from, to };
}
