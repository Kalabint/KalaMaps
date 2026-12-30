/** Making and changing a share link from the app: a signed-in user, for a device they hold. */
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { queryDrives } from '$lib/server/storage/drives';
import { TRIP_GAP_S } from '$lib/server/storage/pulse';
import { createShareToken, setShareTokenSecret } from '$lib/server/security/shareToken';
import { queryLastFix } from '$lib/server/storage/lastFix';
import { fetchTraccarWindow, resolveShareRelay } from '$lib/shared/relayDb';
import {
	KEEP_DAYS,
	type ShareChange,
	type ShareRequest,
	type ShareSettings
} from '$lib/shared/shareRequest';
import {
	isLiveWindow,
	parseShows,
	SHARE_ALIVE_SQL,
	type KnownPosition
} from '$lib/shared/shareRules';
import { publishShareChange } from '$lib/shared/shareBus';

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

const ownPlace = async (placeId: number, userId: number): Promise<boolean> =>
	!!(
		await kmQuery('SELECT 1 FROM km_user_places WHERE id = $1 AND user_id = $2', [placeId, userId])
	).rowCount;

/** The new link's token and end. The caller has checked the right to the device. */
export async function makeShare(
	userId: number,
	req: ShareRequest
): Promise<{ token: string; expiresAt: Date | null } | string> {
	const { serverId, deviceId, window: w, shows } = req;
	if (shows.to !== null && !(await ownPlace(shows.to, userId))) return 'That place does not exist.';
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

/** The change asked for, or why it is none. */
export function parseShareChange(body: unknown): ShareChange | string {
	const b = (body ?? {}) as Record<string, unknown>;
	const change: ShareChange = {};
	for (const key of ['name', 'speed', 'places', 'last'] as const) {
		if (b[key] === undefined) continue;
		if (typeof b[key] !== 'boolean') return 'A switch is on or off.';
		change[key] = b[key];
	}
	if (b.to !== undefined) {
		if (b.to !== null && !Number.isSafeInteger(b.to)) return 'That place does not exist.';
		change.to = b.to as number | null;
	}
	if (b.password !== undefined) {
		if (b.password !== null && (typeof b.password !== 'string' || !b.password))
			return 'Enter a password.';
		change.password = b.password as string | null;
	}
	return Object.keys(change).length ? change : 'Nothing to change.';
}

/** Who asks: the maker of a link, or an administrator, who reaches every link. */
export interface Asker {
	id: number;
	isAdmin: boolean;
}

interface EditedRow {
	server_id: string | null;
	device_id: string;
	view_from: Date;
	view_to: Date | null;
	created_by: string | null;
	places_user_id: string | null;
	shows: unknown;
	protected: boolean;
}

/** A link that still runs and that the asker may change; null otherwise. */
async function editedRow(asker: Asker, id: string): Promise<EditedRow | null> {
	const r = await kmQuery<EditedRow>(
		`SELECT t.server_id, t.device_id, t.view_from, t.view_to, t.created_by, t.places_user_id,
		        t.shows, (t.secret_hash IS NOT NULL) AS protected
		   FROM km_share_tokens t
		  WHERE t.token_hash = $1 AND (t.created_by = $2 OR $3) AND ${SHARE_ALIVE_SQL}`,
		[id, asker.id, asker.isAdmin]
	);
	return r.rows[0] ?? null;
}

const makerOf = (row: EditedRow) => (row.created_by === null ? null : Number(row.created_by));

/**
 * The position a live link could show as last known: the device's newest, while
 * it is from before the window. One in the window takes its place for good.
 */
async function lastBefore(row: EditedRow): Promise<KnownPosition | null> {
	if (!isLiveWindow(row.view_to) || row.server_id === null) return null;
	const last = await lastPosition(row.server_id, Number(row.device_id));
	return last && last.ts <= row.view_from.getTime() ? last : null;
}

async function settings(asker: Asker, row: EditedRow): Promise<ShareSettings> {
	const shows = parseShows(row.shows);
	const maker = makerOf(row);
	const before = await lastBefore(row);
	return {
		live: isLiveWindow(row.view_to),
		maker: maker === null ? 'none' : maker === asker.id ? 'me' : 'other',
		name: shows.name,
		speed: shows.speed,
		places: row.places_user_id !== null,
		to: shows.to,
		last: !!shows.last,
		lastFix: before ? (shows.last?.ts ?? before.ts) : null,
		protected: row.protected
	};
}

export async function readShare(asker: Asker, id: string): Promise<ShareSettings | null> {
	const row = await editedRow(asker, id);
	return row && settings(asker, row);
}

/**
 * Change what a link shows, as far as the request names it; null when the asker
 * has no running link of this id. Place names and the destination are the
 * maker's, never those of an administrator changing another's link. A link
 * without a maker has no destination, and its place names are the asker's.
 */
export async function changeShare(
	asker: Asker,
	id: string,
	change: ShareChange
): Promise<{ deviceId: number; serverId: string | null; now: ShareSettings } | string | null> {
	const row = await editedRow(asker, id);
	if (!row) return null;
	const maker = makerOf(row);
	const { to, last, places, password } = change;
	if (to !== undefined && to !== null) {
		if (!isLiveWindow(row.view_to)) return 'Only a live link has a destination.';
		if (maker !== asker.id) return 'Only who made the link chooses its destination.';
		if (!(await ownPlace(to, asker.id))) return 'That place does not exist.';
	}
	const patch: Record<string, unknown> = {};
	if (change.name !== undefined) patch.name = change.name;
	if (change.speed !== undefined) patch.speed = change.speed;
	if (to !== undefined) patch.to = to;
	if (last) {
		const position = await lastBefore(row);
		if (position) patch.last = position;
	}
	// Merged in the database: two switches saved at once both stay.
	await kmQuery(
		`UPDATE km_share_tokens t
		    SET shows = (COALESCE(t.shows, '{}'::jsonb) - $2::text[]) || $3::jsonb,
		        places_user_id = CASE WHEN $4 THEN $5::bigint ELSE t.places_user_id END
		  WHERE t.token_hash = $1 AND ${SHARE_ALIVE_SQL}`,
		[
			id,
			last === false ? ['last'] : [],
			JSON.stringify(patch),
			places !== undefined,
			places ? (maker ?? asker.id) : null
		]
	);
	// Both tell the open share sockets.
	if (password !== undefined) await setShareTokenSecret(id, password);
	else publishShareChange();
	const after = await editedRow(asker, id);
	if (!after) return null;
	return {
		deviceId: Number(row.device_id),
		serverId: row.server_id,
		now: await settings(asker, after)
	};
}
