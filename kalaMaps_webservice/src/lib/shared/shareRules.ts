// What a share link may show (docs/design/sharing.md): the right of whoever made
// it, the maker's switches and the window that is visible. Read by the web app and
// by the raw-node WS relay, so dependency-free like the other relay modules.

import {
	AROUND_SHARE,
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
/** Fixes read past an end of a window, to find the last one worth believing. */
const BEYOND_ROWS = 1000;

// $1 server, $2 device; `range` takes the further parameters. The pruned track and,
// past its front, the raw fixes: what the track endpoint serves.
const fixSql = (range: string, dir: 'ASC' | 'DESC', rows: number) => `
	SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS ts, lat, lng, speed, accuracy
	FROM (
		(SELECT fixtime, ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lng,
		        COALESCE(speed, 0)::float8 * 1.852 AS speed, accuracy::float8 AS accuracy
		   FROM km_pruned
		  WHERE server_id = $1 AND deviceid = $2 AND ${range}
		    AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		  ORDER BY fixtime ${dir} LIMIT ${rows})
		UNION ALL
		(SELECT fixtime, lat::float8, lon::float8, COALESCE(speed, 0)::float8 * 1.852, accuracy::float8
		   FROM km_positions
		  WHERE server_id = $1 AND deviceid = $2 AND ${range}
		    AND fixtime > COALESCE((SELECT max(fixtime) FROM km_pruned
		                             WHERE server_id = $1 AND deviceid = $2), '-infinity')
		    AND NOT (lat = 0 AND lon = 0) AND is_spike IS NOT TRUE
		  ORDER BY fixtime ${dir} LIMIT ${rows})
	) s
	ORDER BY fixtime ${dir} LIMIT ${rows}`;

const WINDOW = 'fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz';

export type ShareQuery = (
	sql: string,
	params: unknown[]
) => Promise<{ rows: Record<string, unknown>[] }>;

/** Nothing within `m` metres of this spot is sent. */
export interface Circle {
	lat: number;
	lng: number;
	m: number;
}

export function inCircles(p: { lat: number; lng: number }, around: readonly Circle[]): boolean {
	return around.some((c) => metresBetween(c, p) <= c.m);
}

/**
 * `inCircles` of a geometry in SQL; circleParams fills $n, $n+1 and $n+2. The boxes,
 * made once, spare the rows far off: on 500,000 rows the test without them took
 * several times the rest of the totals query.
 */
export const inCirclesSql = (geom: string, n: number) => {
	const circles = `unnest($${n}::float8[], $${n + 1}::float8[], $${n + 2}::float8[]) AS c(lat, lng, m)`;
	const at = 'ST_SetSRID(ST_MakePoint(c.lng, c.lat), 4326)';
	// Metres to degrees, rounded up.
	return `(${geom} && ANY (ARRAY(SELECT ST_Expand(${at},
	    c.m / 100000 / greatest(cos(radians(c.lat)), 0.01), c.m / 100000) FROM ${circles}))
	AND EXISTS (SELECT 1 FROM ${circles} WHERE ST_DistanceSphere(${geom}, ${at}) <= c.m))`;
};

export const circleParams = (around: readonly Circle[]) => [
	around.map((c) => c.lat),
	around.map((c) => c.lng),
	around.map((c) => c.m)
];

export interface VisibleWindow {
	/** null = nothing is visible: the drive has not got far enough from its start. */
	from: Date | null;
	to: Date | null;
	/** The positions cut off, for leaving out the places that hold one. */
	hidden: { lat: number; lng: number }[];
	/** Around the hidden ends: nothing in here is sent, whenever it was recorded. */
	around: Circle[];
}

type Fix = PicturePoint & { accuracy?: number | null };

/** A fix rougher than `m` decides nothing. No figure, or 0, is unknown and counts. */
const sure = (p: Fix, m: number) => !p.accuracy || p.accuracy <= m;

/** The believed fixes of `points` with their way; `points` may run either direction. */
function wayFrom(points: Fix[], m: number) {
	const believed = points.filter((p) => sure(p, m));
	const forward = believed.length < 2 || believed[0].ts <= believed[believed.length - 1].ts;
	const way = splitRuns(forward ? believed : [...believed].reverse()).flat();
	return { believed, outward: forward ? way : way.reverse() };
}

/**
 * The circles of one end of a window, whose fixes `points` start at it. The device
 * stands there before and after, so the fix beyond the window is an end as well: a
 * bad first fix must not leave the real spot open.
 */
function endCircles(points: Fix[], beyond: Fix[], m: number): Circle[] {
	const { believed, outward } = wayFrom(points, m);
	const ends = [beyond.find((p) => sure(p, m)), believed[0], outward[0]];
	// Mostly the same spot twice.
	const spots = new Map(ends.filter((p) => p !== undefined).map((p) => [`${p.lat},${p.lng}`, p]));
	return [...spots.values()].map(({ lat, lng }) => ({ lat, lng, m }));
}

/**
 * The first fix, in `points` order, that is `cut` metres of way from the end they
 * start at, AROUND_SHARE of that as the crow flies (a standing tracker's scatter
 * adds up to way but goes nowhere) and outside the end's circles. -1 when none is.
 */
function firstOutside(points: Fix[], cut: number, around: Circle[]): number {
	const { outward } = wayFrom(points, cut * AROUND_SHARE);
	if (!outward.length) return -1;
	const end = outward[0];
	const p = outward.find(
		(q) =>
			Math.abs(q.way - end.way) >= cut &&
			metresBetween(end, q) >= cut * AROUND_SHARE &&
			!inCircles(q, around)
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
	const read = async (range: string, at: Date[], dir: 'ASC' | 'DESC', rows = END_ROWS) =>
		(await query(fixSql(range, dir, rows), [serverId, deviceId, ...at.map((d) => d.toISOString())]))
			.rows as unknown as Fix[];

	const head = await read(WINDOW, [from, to], 'ASC');
	// The whole window in one read: a short drive loses a fifth of its way at most.
	const whole = head.length < END_ROWS;
	const runs = whole ? wayFrom(head, TRIM_M * AROUND_SHARE).outward : [];
	const total = runs.length ? runs[runs.length - 1].way - runs[0].way : 0;
	const cut = !live && whole ? trimLength(total) : TRIM_M;
	const nothing = { from: null, to: null, hidden: head, around: [] };
	if (!(cut > 0)) return nothing;

	const m = cut * AROUND_SHARE;
	const before = await read('fixtime < $3::timestamptz', [from], 'DESC', BEYOND_ROWS);
	const start = endCircles(head, before, m);
	const first = firstOutside(head, cut, start);
	if (first < 0) return nothing;
	const visibleFrom = new Date(head[first].ts);
	if (live) return { from: visibleFrom, to: null, hidden: head.slice(0, first), around: start };

	const tail = whole ? [...head].reverse() : await read(WINDOW, [from, to], 'DESC');
	const after = await read('fixtime > $3::timestamptz', [to], 'ASC', BEYOND_ROWS);
	const finish = endCircles(tail, after, m);
	const last = firstOutside(tail, cut, finish);
	if (last < 0 || tail[last].ts < head[first].ts) return nothing;
	return {
		from: visibleFrom,
		to: new Date(tail[last].ts),
		hidden: [...head.slice(0, first), ...tail.slice(0, last)],
		around: [...start, ...finish]
	};
}
