import { error, json, type RequestEvent } from '@sveltejs/kit';
import { authorizeDevices, requireDeviceAccess } from '$lib/server/security/permissions';
import { queryLastFix } from '$lib/server/storage/lastFix';

/**
 * GET /api/devices/[id]/last[?server=]
 *
 * The device's newest stored fix (queryLastFix), `fix` null when it has none.
 * `server` is needed only when several of the caller's servers carry the id.
 */
export async function GET(event: RequestEvent) {
	const deviceId = Number(event.params.id);
	if (!Number.isSafeInteger(deviceId)) throw error(400, 'Invalid device id');

	let serverId = event.url.searchParams.get('server');
	if (serverId) {
		await requireDeviceAccess(event.locals, serverId, deviceId);
	} else {
		const auth = await authorizeDevices(event);
		const matches = (auth.allowedDevices ?? []).filter((d) => d.deviceId === deviceId);
		if (matches.length === 0) throw error(403, 'No access to this device');
		if (matches.length > 1) throw error(400, 'Several servers have this id: add ?server=');
		serverId = matches[0].serverId;
	}

	const fix = await queryLastFix(serverId, deviceId);
	return json({
		serverId,
		deviceId,
		fix: fix && { ...fix, ageS: Math.max(0, Math.round((Date.now() - fix.ts) / 1000)) }
	});
}
