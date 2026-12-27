// What a share link may show (docs/design/sharing.md): the right of whoever made
// it, the maker's switches and the window that is visible. Read by the web app and
// by the raw-node WS relay, so dependency-free like the other relay modules.

import { metresBetween } from '../picture/track.js';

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

/** Of a hidden end at least this much is hidden on every side, metres. */
export const HIDDEN_M = 150;
/** The side of a square of the fixed grid that areas are centred on, metres. */
const GRID_M = 200;
/** Half a square's diagonal more, so that any spot in the square keeps HIDDEN_M. */
const AREA_M = Math.ceil(GRID_M * Math.SQRT1_2 + HIDDEN_M);
/**
 * What a receiver may be wrong for at an end of a window, when nothing beyond that
 * end says where it was; a fix no further off in time than this shows it was awake.
 */
const SETTLE_MS = 120_000;
/** Far more than a device sends in that time. */
const SETTLE_ROWS = 5000;
/** The rows, nearest first, among which a sharp fix without spikes is sought: never the history. */
const BELIEVED_ROWS = 1000;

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

/**
 * The area a spot hides: the circle round the middle of the grid square that holds
 * it. Who reconstructs the circle learns the square and no more. The grid is fixed:
 * an offset of its own per link could be averaged out over several links.
 */
export function areaOf({ lat, lng }: { lat: number; lng: number }): Circle {
	const rad = Math.PI / 180;
	const dLat = GRID_M / (6_371_000 * rad);
	const midLat = (Math.floor(lat / dLat) + 0.5) * dLat;
	const dLng = dLat / Math.max(Math.cos(midLat * rad), 1e-6);
	const midLng = (Math.floor(lng / dLng) + 0.5) * dLng;
	return { lat: midLat, lng: ((midLng + 540) % 360) - 180, m: AREA_M };
}

export interface VisibleWindow {
	/** The first and last fix outside all areas; null = nothing is visible. */
	from: Date | null;
	to: Date | null;
	/** The hidden areas: nothing in here is sent, whenever it was recorded. */
	around: Circle[];
	/** Where the hidden ends are, for leaving out the places there. Never sent. */
	spots: { lat: number; lng: number }[];
}

const WINDOW = 'fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz';
const TS = '(extract(epoch FROM fixtime) * 1000)::float8 AS ts';
const RAW_GEOM = 'ST_SetSRID(ST_MakePoint(lon, lat), 4326)';
/** No figure, or 0, is unknown and counts. */
const SHARP = `(accuracy IS NULL OR accuracy <= ${HIDDEN_M})`;

/**
 * The fixes of either table next to one end of `range` ($1 server, $2 device).
 * `believed`: without spikes and rough fixes.
 */
const spotSql = (range: string, dir: 'ASC' | 'DESC', believed: boolean, rows = 1) => {
	const next = (columns: string, table: string, real: string, sharp: string) => {
		const where = `${table} WHERE server_id = $1 AND deviceid = $2 AND ${range} AND ${real}`;
		const order = `ORDER BY fixtime ${dir}`;
		const from = believed
			? `(SELECT * FROM ${where} ${order} LIMIT ${BELIEVED_ROWS}) n WHERE ${sharp}`
			: where;
		return `(SELECT ${TS}, ${columns} FROM ${from} ${order} LIMIT ${rows})`;
	};
	return `
	SELECT ts, lat, lng FROM (
		${next(
			'ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lng',
			'km_pruned',
			'NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)',
			SHARP
		)}
		UNION ALL
		${next(
			'lat::float8, lon::float8 AS lng',
			'km_positions',
			'NOT (lat = 0 AND lon = 0)',
			`is_spike IS NOT TRUE AND ${SHARP}`
		)}
	) s
	ORDER BY ts ${dir} LIMIT ${rows}`;
};

/**
 * The first or last fix of the window ($3, $4) outside the areas ($5 to $7), of what
 * the track endpoint serves: the pruned track and, past its front, the raw fixes.
 */
const outsideSql = (dir: 'ASC' | 'DESC') => `
	SELECT ts FROM (
		(SELECT ${TS} FROM km_pruned
		  WHERE server_id = $1 AND deviceid = $2 AND ${WINDOW}
		    AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0) AND NOT ${inCirclesSql('geom', 5)}
		  ORDER BY fixtime ${dir} LIMIT 1)
		UNION ALL
		(SELECT ${TS} FROM km_positions
		  WHERE server_id = $1 AND deviceid = $2 AND ${WINDOW}
		    AND fixtime > COALESCE((SELECT max(fixtime) FROM km_pruned
		                             WHERE server_id = $1 AND deviceid = $2), '-infinity')
		    AND NOT (lat = 0 AND lon = 0) AND is_spike IS NOT TRUE
		    AND NOT ${inCirclesSql(RAW_GEOM, 5)}
		  ORDER BY fixtime ${dir} LIMIT 1)
	) s
	ORDER BY ts ${dir} LIMIT 1`;

/**
 * The part of [from, to] a link with start and end hidden shows. A live window has
 * no end yet, so only its start is hidden. The same rule holds at both ends.
 */
export async function visibleWindow(
	query: ShareQuery,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	live: boolean
): Promise<VisibleWindow> {
	const read = async (sql: string, ...more: unknown[]) =>
		(await query(sql, [serverId, deviceId, ...more])).rows as unknown as {
			ts: number;
			lat: number;
			lng: number;
		}[];
	/** As recorded, and once more without spikes and rough fixes. */
	const beside = async (range: string, at: Date[], dir: 'ASC' | 'DESC') => {
		const times = at.map((d) => d.toISOString());
		return [
			...(await read(spotSql(range, dir, false), ...times)),
			...(await read(spotSql(range, dir, true), ...times))
		];
	};

	/**
	 * The spots of one end, and the time of its outermost fix when the receiver may
	 * have been wrong there: nothing within SETTLE_MS of that is shown then.
	 */
	const end = async (range: string, at: Date, dir: 'ASC' | 'DESC') => {
		const beyond = await beside(range, [at], dir === 'ASC' ? 'DESC' : 'ASC');
		const own = await beside(WINDOW, [from, to], dir);
		const spots = [...beyond, ...own];
		if (!own.length) return { spots, unsure: null };
		const edge = own[0].ts;
		const areas = own.map(areaOf);
		// Awake: a fix shortly beyond the end, or the device found where the end's own
		// fixes put it (the first of `beyond` is as recorded, the nearest).
		const awake =
			beyond.length > 0 &&
			(Math.abs(beyond[0].ts - edge) <= SETTLE_MS || beyond.every((p) => inCircles(p, areas)));
		if (awake) return { spots, unsure: null };
		const span = dir === 'ASC' ? [edge, edge + SETTLE_MS] : [edge - SETTLE_MS, edge];
		const within = span.map((t) => new Date(t).toISOString());
		spots.push(...(await read(spotSql(WINDOW, dir, false, SETTLE_ROWS), ...within)));
		return { spots, unsure: edge };
	};

	const start = await end('fixtime < $3::timestamptz', from, 'ASC');
	// A live window has no end yet.
	const finish = live ? null : await end('fixtime > $3::timestamptz', to, 'DESC');
	const spots = [...start.spots, ...(finish?.spots ?? [])];
	// Each fix of unsure minutes lies in its own area; and until those of the start are
	// over, not all of them are known.
	const since = start.unsure === null ? from : new Date(start.unsure + SETTLE_MS + 1);
	const until = !finish || finish.unsure === null ? to : new Date(finish.unsure - SETTLE_MS - 1);

	const around = [...new Map(spots.map(areaOf).map((c) => [`${c.lat},${c.lng}`, c])).values()];
	const outside = async (dir: 'ASC' | 'DESC') =>
		(
			await read(outsideSql(dir), since.toISOString(), until.toISOString(), ...circleParams(around))
		)[0];
	const shown = spots.length ? await outside('ASC') : undefined;
	if (!shown) return { from: null, to: null, around, spots };
	const last = live ? undefined : await outside('DESC');
	return {
		from: new Date(shown.ts),
		to: last ? new Date(last.ts) : null,
		around,
		spots
	};
}
