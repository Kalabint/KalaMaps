// What a share link may show (docs/design/sharing.md): the right of whoever made
// it, the maker's switches and the window that is visible. Read by the web app and
// by the raw-node WS relay, so dependency-free like the other relay modules.

import {
	metresBetween,
	splitRuns,
	TRIM_M,
	trimLength,
	type PicturePoint
} from '../picture/track.js';

// Account `u` holds link `t`'s device: every one for an administrator.
const HOLDS = `(u.is_admin OR (
	         EXISTS (SELECT 1 FROM km_device_access a WHERE a.user_id = u.id
	                  AND a.server_id = t.server_id AND a.device_id = t.device_id AND a.kind = 'allow')
	     AND NOT EXISTS (SELECT 1 FROM km_device_access b WHERE b.user_id = u.id
	                  AND b.server_id = t.server_id AND b.device_id = t.device_id AND b.kind = 'block')))`;

/** Whether the maker of link `t` holds its device, whatever state the account is in. */
export const SHARE_HELD_SQL = `EXISTS (SELECT 1 FROM km_users u WHERE u.id = t.created_by AND ${HOLDS})`;

/**
 * Whether the account that made link `t` may still show its device: enabled, not
 * expired and holding the device. A link without a maker (made by a phone with its
 * Traccar token, or before links named one) has no account to check.
 */
export const SHARE_RIGHT_SQL = `(t.created_by IS NULL OR EXISTS (
	SELECT 1 FROM km_users u WHERE u.id = t.created_by AND NOT u.disabled
	   AND (u.expires_at IS NULL OR u.expires_at > now()) AND ${HOLDS}))`;

/** A link of `km_share_tokens t` that works. */
export const SHARE_ALIVE_SQL = `t.revoked_at IS NULL
	AND (t.expires_at IS NULL OR t.expires_at > now()) AND ${SHARE_RIGHT_SQL}`;

export interface ShareShows {
	/** The device's name, on the page. */
	name: boolean;
	speed: boolean;
	/** false: where the window starts and ends stays hidden. */
	ends: boolean;
	/** The maker's place the live car is expected at; null = no way ahead. */
	to: number | null;
}

/** km_share_tokens.shows; NULL (a link made without switches) is what such a link shows. */
export function parseShows(stored: unknown): ShareShows {
	const s = (stored ?? {}) as Partial<Record<keyof ShareShows, unknown>>;
	return {
		name: s.name === true,
		speed: s.speed !== false,
		ends: s.ends !== false,
		to: typeof s.to === 'number' ? s.to : null
	};
}

/** Live while the window has no end, or one that is still to come. */
export function isLiveWindow(viewTo: Date | null, now: number = Date.now()): boolean {
	return viewTo === null || viewTo.getTime() > now;
}

/** Fixes read from each end of a window; a way longer than this is cut by TRIM_M. */
const END_ROWS = 20000;

// $1 server, $2 device, $3 from, $4 to. The pruned track and, past its front, the
// raw fixes: what the track endpoint serves.
const endSql = (dir: 'ASC' | 'DESC') => `
	SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS ts, lat, lng, speed
	FROM (
		(SELECT fixtime, ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lng,
		        COALESCE(speed, 0)::float8 * 1.852 AS speed
		   FROM km_pruned
		  WHERE server_id = $1 AND deviceid = $2
		    AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
		    AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		  ORDER BY fixtime ${dir} LIMIT ${END_ROWS})
		UNION ALL
		(SELECT fixtime, lat::float8, lon::float8, COALESCE(speed, 0)::float8 * 1.852
		   FROM km_positions
		  WHERE server_id = $1 AND deviceid = $2
		    AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
		    AND fixtime > COALESCE((SELECT max(fixtime) FROM km_pruned
		                             WHERE server_id = $1 AND deviceid = $2), '-infinity')
		    AND NOT (lat = 0 AND lon = 0) AND is_spike IS NOT TRUE
		  ORDER BY fixtime ${dir} LIMIT ${END_ROWS})
	) s
	ORDER BY fixtime ${dir} LIMIT ${END_ROWS}`;

export type ShareQuery = (
	sql: string,
	params: unknown[]
) => Promise<{ rows: Record<string, unknown>[] }>;

export interface VisibleWindow {
	/** null = nothing is visible: the drive has not got far enough from its start. */
	from: Date | null;
	to: Date | null;
	/** The positions cut off, for leaving out the places that hold one. */
	hidden: { lat: number; lng: number }[];
}

/**
 * The first fix, in `points` order, that is `cut` metres of way from the end they
 * start at and half of that as the crow flies: a standing tracker's scatter adds up
 * to way but goes nowhere. -1 when none is.
 */
function firstOutside(points: PicturePoint[], cut: number): number {
	const forward = points.length < 2 || points[0].ts <= points[points.length - 1].ts;
	const ordered = forward ? points : [...points].reverse();
	const way = splitRuns(ordered).flat();
	if (!way.length) return -1;
	const end = forward ? way[0] : way[way.length - 1];
	const outward = forward ? way : [...way].reverse();
	const p = outward.find(
		(q) => Math.abs(q.way - end.way) >= cut && metresBetween(end, q) >= cut / 2
	);
	return p ? points.findIndex((q) => q.ts === p.ts) : -1;
}

/**
 * The part of [from, to] a link with start and end hidden shows. A live window has
 * no end yet, so only its start is cut.
 */
export async function visibleWindow(
	query: ShareQuery,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	live: boolean
): Promise<VisibleWindow> {
	const params = [serverId, deviceId, from.toISOString(), to.toISOString()];
	const read = async (dir: 'ASC' | 'DESC') =>
		(await query(endSql(dir), params)).rows as unknown as PicturePoint[];

	const head = await read('ASC');
	// The whole window in one read: a short drive loses a fifth of its way at most.
	const whole = head.length < END_ROWS;
	const runs = whole ? splitRuns(head).flat() : [];
	const total = runs.length ? runs[runs.length - 1].way - runs[0].way : 0;
	const cut = !live && whole ? trimLength(total) : TRIM_M;
	const nothing = { from: null, to: null, hidden: head };
	if (!(cut > 0)) return nothing;

	const first = firstOutside(head, cut);
	if (first < 0) return nothing;
	const visibleFrom = new Date(head[first].ts);
	if (live) return { from: visibleFrom, to: null, hidden: head.slice(0, first) };

	const tail = whole ? [...head].reverse() : await read('DESC');
	const last = firstOutside(tail, cut);
	if (last < 0 || tail[last].ts < head[first].ts) return nothing;
	return {
		from: visibleFrom,
		to: new Date(tail[last].ts),
		hidden: [...head.slice(0, first), ...tail.slice(0, last)]
	};
}
