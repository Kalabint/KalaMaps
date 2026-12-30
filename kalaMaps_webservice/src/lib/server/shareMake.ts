/** Making a share link from the app: a signed-in user, for a device they hold. */
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { queryDrives } from '$lib/server/storage/drives';
import { TRIP_GAP_S } from '$lib/server/storage/pulse';
import { createShareToken } from '$lib/server/security/shareToken';
import { queryLastFix } from '$lib/server/storage/lastFix';
import { fetchTraccarWindow, resolveShareRelay } from '$lib/shared/relayDb';
import { KEEP_DAYS, type ShareRequest } from '$lib/shared/shareRequest';
import type { KnownPosition } from '$lib/shared/shareRules';

const DAY_MS = 86_400_000;
/** A drive older at its start than this is not offered as "this drive". */
const RUNNING_LOOKBACK_MS = 2 * DAY_MS;

/** When the drive that is running now began; null when the device is not driving. */
export async function runningDriveStart(
	serverId: string,
	deviceId: number
): Promise<number | null> {
	const now = Date.now();
	const [newest] = await queryDrives(
		'UTC',
		serverId,
		deviceId,
		new Date(now - RUNNING_LOOKBACK_MS),
		new Date(now)
	);
	return newest && now - newest.endedAt < TRIP_GAP_S * 1000 ? newest.startedAt : null;
}

/** What Traccar holds and the loader has not brought over yet. */
const UPSTREAM_LOOKBACK_MS = 30 * 60_000;
const UPSTREAM_WAIT_MS = 3000;

async function upstreamFixes(
	serverId: string,
	deviceId: number,
	now: number
): Promise<KnownPosition[]> {
	const relay = await resolveShareRelay(serverId);
	if (!relay) return [];
	const since = new Date(now - UPSTREAM_LOOKBACK_MS);
	const rows = await Promise.race([
		fetchTraccarWindow(relay, [deviceId], since, new Date(now)),
		new Promise<[]>((done) => setTimeout(done, UPSTREAM_WAIT_MS, []).unref())
	]);
	return rows.map((p) => ({ ts: Date.parse(p.fixTime), lat: p.latitude, lng: p.longitude }));
}

/** The newest position the device has, stored or at Traccar, however old; null without one. */
export async function lastPosition(
	serverId: string,
	deviceId: number
): Promise<KnownPosition | null> {
	const now = Date.now();
	const [stored, upstream] = await Promise.all([
		queryLastFix(serverId, deviceId),
		upstreamFixes(serverId, deviceId, now)
	]);
	if (stored) upstream.push({ ts: stored.ts, lat: stored.lat, lng: stored.lon });
	let newest: KnownPosition | null = null;
	for (const p of upstream)
		if (p.ts <= now && (p.lat !== 0 || p.lng !== 0) && p.ts > (newest?.ts ?? 0)) newest = p;
	return newest;
}

const isTime = (v: unknown): v is number =>
	typeof v === 'number' && Number.isFinite(v) && !isNaN(new Date(v).getTime());

/** The request, or why it is none. */
export function parseShareRequest(body: unknown): ShareRequest | string {
	const b = (body ?? {}) as Record<string, unknown>;
	const { serverId, deviceId } = b;
	if (typeof serverId !== 'string' || !serverId || !Number.isSafeInteger(deviceId))
		return 'Choose a device.';
	const w = (b.window ?? {}) as Record<string, unknown>;
	const s = (b.shows ?? {}) as Record<string, unknown>;
	let window: ShareRequest['window'];
	if (w.kind === 'live') {
		if (w.start !== 'now' && w.start !== 'drive') return 'Choose where it starts.';
		if (w.until !== null && !(isTime(w.until) && w.until > Date.now()))
			return 'The end has to be later than now.';
		window = { kind: 'live', start: w.start, until: w.until };
	} else if (w.kind === 'drive') {
		if (!isTime(w.from) || !isTime(w.to) || w.to <= w.from) return 'The drive has no window.';
		if (w.keep !== 'week' && w.keep !== 'month' && w.keep !== null)
			return 'Choose how long it lasts.';
		window = { kind: 'drive', from: w.from, to: w.to, keep: w.keep };
	} else return 'Choose what to share.';
	const password = b.password ?? null;
	if (password !== null && typeof password !== 'string') return 'The password must be text.';
	return {
		serverId,
		deviceId: deviceId as number,
		window,
		shows: {
			name: s.name === true,
			speed: s.speed === true,
			places: s.places === true,
			to: window.kind === 'live' && Number.isSafeInteger(s.to) ? (s.to as number) : null,
			last: window.kind === 'live' && window.start === 'now' && s.last === true
		},
		password: password || null
	};
}

/** The new link's token and end. The caller has checked the right to the device. */
export async function makeShare(
	userId: number,
	req: ShareRequest
): Promise<{ token: string; expiresAt: Date | null } | string> {
	const { serverId, deviceId, window: w, shows } = req;
	if (shows.to !== null) {
		const own = await kmQuery('SELECT 1 FROM km_user_places WHERE id = $1 AND user_id = $2', [
			shows.to,
			userId
		]);
		if (!own.rowCount) return 'That place does not exist.';
	}
	let viewFrom: Date;
	let viewTo: Date | null;
	let expiresAt: Date | null;
	let last: KnownPosition | null = null;
	if (w.kind === 'live') {
		// "Now" is this moment: no earlier fix is part of the link, whenever it arrives.
		const from = w.start === 'drive' ? await runningDriveStart(serverId, deviceId) : Date.now();
		if (w.start === 'now' && shows.last) last = await lastPosition(serverId, deviceId);
		if (from === null) return 'No drive is running.';
		viewFrom = new Date(from);
		// A live link ends with its window.
		viewTo = expiresAt = w.until === null ? null : new Date(w.until);
	} else {
		viewFrom = new Date(w.from);
		viewTo = new Date(w.to);
		expiresAt = w.keep === null ? null : new Date(Date.now() + KEEP_DAYS[w.keep] * DAY_MS);
	}
	return createShareToken({
		deviceId,
		serverId,
		viewFrom,
		viewTo,
		expiresAt,
		secret: req.password,
		placesUserId: shows.places ? userId : null,
		createdBy: userId,
		shows: { name: shows.name, speed: shows.speed, to: shows.to, ...(last ? { last } : {}) }
	});
}
