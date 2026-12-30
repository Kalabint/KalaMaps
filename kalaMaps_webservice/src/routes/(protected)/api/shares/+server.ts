import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import { requireDeviceAccess, requireDeviceParam } from '$lib/server/security/permissions';
import { listOwnShares, shareBase } from '$lib/server/security/shareToken';
import {
	lastPosition,
	makeShare,
	parseShareRequest,
	runningDriveStart
} from '$lib/server/shareMake';

/**
 * GET /api/shares[?device=serverId:deviceId]: the caller's own links, of one device
 * with `device`, and then whether a drive of it is running (driveStart, epoch ms)
 * and the time of its last known position (lastFix, epoch ms).
 */
export async function GET(event: RequestEvent) {
	const user = event.locals.user!;
	const ref = event.url.searchParams.has('device') ? await requireDeviceParam(event) : null;
	const all = await listOwnShares(user.id, shareBase());
	if (!ref) return json({ shares: all });
	const [driveStart, last] = await Promise.all([
		runningDriveStart(ref.serverId, ref.deviceId),
		lastPosition(ref.serverId, ref.deviceId)
	]);
	return json({
		shares: all.filter((s) => s.serverId === ref.serverId && s.deviceId === ref.deviceId),
		driveStart,
		lastFix: last?.ts ?? null
	});
}

/** POST /api/shares (shared/shareRequest.ts): a link to a device the caller holds. */
export async function POST(event: RequestEvent) {
	const user = event.locals.user!;
	const body = parseShareRequest(await event.request.json().catch(() => null));
	if (typeof body === 'string') throw error(400, body);
	await requireDeviceAccess(event.locals, body.serverId, body.deviceId);
	const made = await makeShare(user.id, body);
	if (typeof made === 'string') throw error(400, made);
	await audit(user, 'share.create', `device:${body.deviceId}`, {
		serverId: body.serverId,
		window: body.window,
		shows: body.shows,
		expiresAt: made.expiresAt?.toISOString() ?? null,
		protected: body.password !== null
	});
	return json({
		url: `${shareBase()}/tripshare/${made.token}`,
		expiresAt: made.expiresAt?.getTime() ?? null
	});
}
