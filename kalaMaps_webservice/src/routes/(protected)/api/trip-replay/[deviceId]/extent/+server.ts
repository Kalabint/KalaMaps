import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { queryDriveAt, queryDriveStats } from '$lib/server/storage/drives';
import { TRIP_GAP_S } from '$lib/shared/trips';
import { authorizeDevices } from '$lib/server/security/permissions';
import { queryTripQuality } from '$lib/server/storage/tripQuality';

/** Widest silence still counted as part of one trip, in seconds. */
const MAX_GAP_S = 6 * 3600;

/**
 * GET /api/trip-replay/:deviceId/extent?at=<iso>&gap_s=900[&server=][&quality=0]
 *
 * The [from, to] of the trip containing `at`: the drive of the list, else the run
 * between two silences (queryDriveAt). Point-route needs this before it can load
 * anything: the click identifies an instant, not a window. quality=0 leaves the
 * data quality out, for a caller that asks ../quality once it has the window.
 *
 * Same auth path and ?server= disambiguation as the track endpoint next to it —
 * a caller must not learn a device's movement times through a route that skips
 * the grant check.
 */
export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const deviceId = parseInt(params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device ID');
	const serverId = url.searchParams.get('server');

	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason || 'Unauthorized');
	const allowed = authResult.allowedDevices ?? [];
	const match = serverId
		? allowed.find((d) => d.serverId === serverId && d.deviceId === deviceId)
		: allowed.find((d) => d.deviceId === deviceId);
	if (!match) throw error(403, 'Not authorised for this device');

	const atParam = url.searchParams.get('at');
	if (!atParam) throw error(400, 'at is required');
	const at = new Date(atParam);
	if (isNaN(at.getTime())) throw error(400, 'Invalid at');

	const gapS = parseInt(url.searchParams.get('gap_s') ?? String(TRIP_GAP_S));
	if (isNaN(gapS) || gapS <= 0 || gapS > MAX_GAP_S) {
		throw error(400, `gap_s must be 1..${MAX_GAP_S}`);
	}

	const extent = await queryDriveAt(match.serverId, deviceId, at, gapS);
	if (!extent) return json({ extent: null, stats: null });

	// Totals come back with the extent, not from the drawn track: the track is
	// LOD'd by zoom, so anything measured off it would change as the camera moves.
	const [stats, quality] = await Promise.all([
		queryDriveStats(match.serverId, deviceId, extent),
		url.searchParams.get('quality') === '0'
			? undefined
			: queryTripQuality(match.serverId, deviceId, extent.from, extent.to)
	]);

	return json({
		extent: {
			from: extent.from.toISOString(),
			to: extent.to.toISOString(),
			// true = the run was still going where the scan stopped, so [from,to] is
			// a floor. The caller renders it rather than failing; nothing downstream
			// treats it as exact.
			truncated: extent.truncated
		},
		stats,
		quality
	});
}
