import { json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceIdParam } from '$lib/server/security/permissions';
import { queryLastFix, querySatelliteTime } from '$lib/server/storage/lastFix';

/**
 * GET /api/devices/[id]/last[?server=]
 *
 * The device's newest stored fix (queryLastFix), `fix` null when it has none.
 * `server` is needed only when several of the caller's servers carry the id.
 * satTs (querySatelliteTime) is how old the place really is for a tracker that
 * has lost its satellites.
 * speedKmh is rounded to 0.1 here: converting from knots leaves float noise.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceIdParam(event);

	const fix = await queryLastFix(serverId, deviceId);
	const satTs = fix && (await querySatelliteTime(serverId, deviceId));
	return json({
		serverId,
		deviceId,
		fix: fix && {
			...fix,
			satTs,
			speedKmh: fix.speedKmh === null ? null : Math.round(fix.speedKmh * 10) / 10,
			ageS: Math.max(0, Math.round((Date.now() - fix.ts) / 1000))
		}
	});
}
