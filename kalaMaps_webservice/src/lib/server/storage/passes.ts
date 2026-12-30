import { kmQueryLong } from './kalamapsDb';
import { IGN_SQL, MOVING_KMH, RESTART_S, TRIP_CTE, TRIP_GAP_S } from './pulse';
import type { DeviceRef } from '$lib/deviceRef';

/**
 * Passes: every drive that went through a spot, one per (device, run).
 *
 * km_pruned is decimated, so a vehicle can cross a spot with no kept fix inside
 * any small radius (measured on a motorway corridor: 11-54% of passes had no fix in
 * the cell). The match is therefore on the segment between two consecutive kept
 * fixes of one device, not on the fixes.
 */

/**
 * How far from the spot a fix is looked for: a spot up to this far inside a tunnel
 * gets its passes, the middle of a long one does not, since a longer reach reads
 * several times as long. Bounds the read, not what counts as driven (droveOn).
 */
const REACH_M = 500;
/** A longer segment's chord says nothing about the speed: a position held in a tunnel jumps. */
const SPEED_SEG_M = 1000;

export const MAX_RADIUS_M = 100;
export const DEFAULT_RADIUS_M = 15;
export const MAX_PAGE = 200;

export interface Pass {
	serverId: string;
	deviceId: number;
	/** First and last time a segment of this run was nearest the spot. */
	first: string;
	last: string;
	/** Mean speed of the crossing segments (km/h); null across a hole or without elapsed time. */
	kmh: number | null;
}

export interface PassesResult {
	total: number;
	passes: Pass[];
}

interface PassSearch {
	/** How far beyond the radius candidate fixes are looked for, metres. */
	reachM: number;
	/** Further conditions on the candidate fixes (km_pruned p), as SQL. */
	fixes?: string;
	/** Further conditions on the segments through the spot (s.a_g to s.b_g), as SQL. */
	segments?: string;
	/** Only the newest visits, at most this many. */
	visits?: number;
}

/**
 * The passes at a spot as CTEs, the last one `passes`. Parameters: $1 server ids,
 * $2 device ids (paired), $3 lng, $4 lat, $5 from, $6 to, $7 radius m. fixtime is
 * naive UTC. Candidate fixes are searched out to radius + reachM: a segment up to
 * twice reachM long that passes within the radius has an end within that.
 */
const passesCtes = ({ reachM, fixes = '', segments = '', visits }: PassSearch) => `
WITH want AS (SELECT * FROM unnest($1::text[], $2::bigint[]) AS u(server_id, deviceid)),
pt AS (SELECT ST_SetSRID(ST_MakePoint($3::float8, $4::float8), 4326) AS g),
-- Fixes near the spot, through the GiST index. The window is padded by one gap
-- so a segment whose near end falls just outside the range is still found.
cand AS (
	SELECT p.server_id, p.deviceid, p.fixtime
	FROM km_pruned p
	JOIN want w ON w.server_id = p.server_id AND w.deviceid = p.deviceid, pt
	WHERE p.geom && ST_MakeEnvelope(
	        $3::float8 - ($7::float8 + ${reachM}) / (111320 * cos(radians($4::float8))),
	        $4::float8 - ($7::float8 + ${reachM}) / 111320,
	        $3::float8 + ($7::float8 + ${reachM}) / (111320 * cos(radians($4::float8))),
	        $4::float8 + ($7::float8 + ${reachM}) / 111320, 4326)
	  AND p.fixtime >= $5::timestamp - interval '${TRIP_GAP_S} s'
	  AND p.fixtime <= $6::timestamp + interval '${TRIP_GAP_S} s'
	  AND ST_DWithin(p.geom::geography, pt.g::geography, $7::float8 + ${reachM})${fixes}
),
-- A visit is a device's run of candidates with no gap over one trip gap.
-- Probing the neighbours of every candidate cost two btree lookups each (over a
-- million on a dense spot); a visit needs one range read instead.
cv AS (
	SELECT server_id, deviceid, fixtime,
	       CASE WHEN fixtime - lag(fixtime) OVER w > interval '${TRIP_GAP_S} s' THEN 1 ELSE 0 END AS brk
	FROM cand WINDOW w AS (PARTITION BY server_id, deviceid ORDER BY fixtime)
),
visits AS (
	SELECT server_id, deviceid, v,
	       min(fixtime) AS t0, max(fixtime) AS t1
	FROM (SELECT *, sum(brk) OVER (PARTITION BY server_id, deviceid ORDER BY fixtime) AS v FROM cv) x
	GROUP BY server_id, deviceid, v${visits ? `\n\tORDER BY max(fixtime) DESC LIMIT ${visits}` : ''}
),
-- Every fix of the visit's time range (the (server, device, fixtime) btree), plus
-- the one fix before and the one after, so the segments entering and leaving the
-- candidates exist.
fx AS (
	SELECT v.server_id, v.deviceid, v.v, k.id, k.fixtime, k.geom
	FROM visits v, LATERAL (
		(SELECT id, fixtime, geom FROM km_pruned k
		 WHERE k.server_id = v.server_id AND k.deviceid = v.deviceid AND k.fixtime < v.t0
		 ORDER BY k.fixtime DESC LIMIT 1)
		UNION ALL
		(SELECT id, fixtime, geom FROM km_pruned k
		 WHERE k.server_id = v.server_id AND k.deviceid = v.deviceid
		   AND k.fixtime >= v.t0 AND k.fixtime <= v.t1)
		UNION ALL
		(SELECT id, fixtime, geom FROM km_pruned k
		 WHERE k.server_id = v.server_id AND k.deviceid = v.deviceid AND k.fixtime > v.t1
		 ORDER BY k.fixtime LIMIT 1)
	) k
),
-- Consecutive fixes within a visit. A segment that passes within radius of the
-- spot always has an end among the candidates, so it lies in a visit's range.
segs AS (
	SELECT server_id, deviceid,
	       lag(fixtime) OVER w AS a_t, fixtime AS b_t, lag(geom) OVER w AS a_g, geom AS b_g
	FROM fx WINDOW w AS (PARTITION BY server_id, deviceid, v ORDER BY fixtime, id)
),
hit AS (
	SELECT s.server_id, s.deviceid,
	       -- time at the point of the segment nearest the spot, interpolated
	       s.a_t + (s.b_t - s.a_t) * ST_LineLocatePoint(l.line, pt.g) AS t,
	       CASE WHEN s.b_t > s.a_t AND ST_Length(l.line::geography) <= ${SPEED_SEG_M}
	            THEN ST_Length(l.line::geography) / extract(epoch FROM s.b_t - s.a_t) * 3.6 END AS kmh
	FROM segs s, pt, LATERAL (SELECT ST_MakeLine(s.a_g, s.b_g) AS line) l
	WHERE s.a_t IS NOT NULL
	  AND s.b_t - s.a_t <= interval '${TRIP_GAP_S} s'
	  -- Cheap planar box test before the geography checks. A line within r of the spot
	  -- has its nearest point inside the spot's r-box, so its own box meets that box;
	  -- the 10 m is slack for the degree-to-metre approximation.
	  AND l.line && ST_MakeEnvelope(
	        $3::float8 - ($7::float8 + 10) / (111320 * cos(radians($4::float8))),
	        $4::float8 - ($7::float8 + 10) / 111320,
	        $3::float8 + ($7::float8 + 10) / (111320 * cos(radians($4::float8))),
	        $4::float8 + ($7::float8 + 10) / 111320, 4326)
	  AND ST_DWithin(l.line::geography, pt.g::geography, $7::float8)${segments}
),
ev AS (
	SELECT *, CASE WHEN t - lag(t) OVER (PARTITION BY server_id, deviceid ORDER BY t)
	                    > interval '${TRIP_GAP_S} s' THEN 1 ELSE 0 END AS brk
	FROM hit WHERE t >= $5::timestamp AND t <= $6::timestamp
),
grp AS (
	SELECT *, sum(brk) OVER (PARTITION BY server_id, deviceid ORDER BY t) AS g FROM ev
),
passes AS (
	SELECT server_id, deviceid, min(t) AS t_first, max(t) AS t_last, avg(kmh) AS kmh
	FROM grp GROUP BY server_id, deviceid, g
)`;

// $8 limit, $9 offset.
const passesSql = () => `${passesCtes({ reachM: REACH_M })}
SELECT server_id AS "serverId", deviceid::int AS "deviceId",
       to_char(t_first, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first,
       to_char(t_last, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last,
       kmh::float8 AS kmh, count(*) OVER ()::int AS total
FROM passes ORDER BY t_last DESC LIMIT $8::int OFFSET $9::int`;

export async function queryPasses(
	devices: DeviceRef[],
	at: { lng: number; lat: number },
	range: { from: Date; to: Date },
	radiusM: number,
	limit: number,
	offset: number,
	signal?: AbortSignal
): Promise<PassesResult> {
	if (devices.length === 0) return { total: 0, passes: [] };
	const r = await kmQueryLong<Pass & { total: number }>(
		passesSql(),
		[
			devices.map((d) => d.serverId),
			devices.map((d) => d.deviceId),
			at.lng,
			at.lat,
			range.from.toISOString(),
			range.to.toISOString(),
			radiusM,
			limit,
			offset
		],
		{ signal }
	);
	return {
		// OFFSET past the last pass returns no row to carry the count.
		total: r.rows[0]?.total ?? 0,
		passes: r.rows.map(({ serverId, deviceId, first, last, kmh }) => ({
			serverId,
			deviceId,
			first,
			last,
			kmh
		}))
	};
}

/** A drive that came past, for reading how it went on: its fixes around the pass. */
export interface PassTrack extends DeviceRef {
	/** The pass, epoch s: the first and last time it was nearest the spot. */
	first: number;
	last: number;
	/** [lng, lat, seconds after `first`] per fix, flat and in time order. */
	fixes: Float64Array;
	/** When that drive ended (driveEnd), seconds after `first`; null or absent: not known to. */
	end?: number | null;
}

/** The reach for the tracks: past the spacing of their candidate fixes (64 m tier). */
const TRACK_REACH_M = 150;
/** Newest visits looked at: what bounds the read on a corridor with thousands. */
const TRACK_VISITS = 400;
/** Seconds of the track before the pass, to compare with the way the car came. */
const TRACK_BACK_S = 120;
/** Fixes read per track: 1 a second over the longest horizon, twice. */
const TRACK_FIXES = 720;
/** cos 45 deg: a pass further off the heading went another way. */
const HEADING_COS = 0.7;

// $8 heading deg, $9 tracks, $10 seconds onward. The candidates are the fixes of
// the 64 m tier (the index with device and time in it): a drive keeps one every
// 64 to 130 m, so one is always within the pad, and there are a sixth as many.
// The fix after the window tells a car that stood from a track that was cut.
// The rows read are cut into drives by the drives list's own rule (TRIP_CTE),
// each pass numbered as if it were a device; the M of a point carries the result.
const tracksSql = () => `${passesCtes({
	reachM: TRACK_REACH_M,
	fixes: '\n\t  AND p.d_log2 >= 6',
	segments: `
	  AND cos(ST_Azimuth(s.a_g::geography, s.b_g::geography) - radians($8::float8)) > ${HEADING_COS}`,
	visits: TRACK_VISITS
})},
newest AS (
	SELECT *, row_number() OVER (ORDER BY t_last DESC) AS no
	FROM passes ORDER BY t_last DESC LIMIT $9::int
),
seq AS (
	SELECT r.*, lag(fixtime) OVER w AS prev_ft, lag(geom) OVER w AS prev_geom,
	       CASE WHEN fixtime - lag(fixtime) OVER w > interval '${TRIP_GAP_S} s' THEN 1 ELSE 0 END AS is_start
	FROM (
		SELECT n.no AS deviceid, k.id, k.fixtime, k.geom, k.speed, k.t_log2, ${IGN_SQL} AS ign
		FROM newest n, LATERAL (
			(SELECT id, fixtime, geom, speed, t_log2, attributes FROM km_pruned k
			 WHERE k.server_id = n.server_id AND k.deviceid = n.deviceid
			   AND k.fixtime >= n.t_first - interval '${TRACK_BACK_S} s'
			   AND k.fixtime <= n.t_last + $10::float8 * interval '1 s'
			 ORDER BY k.fixtime LIMIT ${TRACK_FIXES})
			UNION ALL
			(SELECT id, fixtime, geom, speed, t_log2, attributes FROM km_pruned k
			 WHERE k.server_id = n.server_id AND k.deviceid = n.deviceid
			   AND k.fixtime > n.t_last + $10::float8 * interval '1 s'
			 ORDER BY k.fixtime LIMIT 1)
		) k
	) r
	WINDOW w AS (PARTITION BY deviceid ORDER BY fixtime)
)${TRIP_CTE}
SELECT n.server_id AS "serverId", n.deviceid::int AS "deviceId",
       extract(epoch FROM n.t_first)::float8 AS first, extract(epoch FROM n.t_last)::float8 AS last,
       ST_AsBinary(ST_MakeLine(
         ST_MakePoint(ST_X(k.geom), ST_Y(k.geom), extract(epoch FROM k.fixtime - n.t_first),
                      4 * k.trip_no + 2 * k.aside::int
                      + (k.ign IS FALSE AND COALESCE(k.speed, 0) * 1.852 < ${MOVING_KMH})::int)
         ORDER BY k.fixtime, k.id), 'NDR') AS track
FROM newest n JOIN tripped k ON k.deviceid = n.no
GROUP BY n.no, n.server_id, n.deviceid, n.t_first, n.t_last
ORDER BY n.no`;

/** WKB of a LINESTRING ZM, little endian: 1 byte order, 4 type, 4 count, then the doubles. */
function wkbLine(b: Buffer): Float64Array {
	const out = new Float64Array((b.length - 9) / 8);
	for (let i = 0; i < out.length; i++) out[i] = b.readDoubleLE(9 + 8 * i);
	return out;
}

/**
 * When the drive that came past ended, from its points (lng, lat, t, mark: 4 x
 * the drive's number + 2 for a row of a stand + 1 for ignition off and not
 * moving): at its last row that is of no stand, once a further drive follows or
 * the ignition has stayed off for RESTART_S to the end of what was read. Null
 * while it goes on as far as is known.
 */
export function driveEnd(points: Float64Array): number | null {
	let at = 0;
	while (at + 4 < points.length && points[at + 6] <= 0) at += 4;
	const drive = Math.floor(points[at + 3] / 4);
	let end: number | null = null;
	let offFrom: number | null = null;
	let t = 0;
	for (let i = 0; i < points.length; i += 4) {
		const mark = points[i + 3];
		const no = Math.floor(mark / 4);
		if (no > drive) return end;
		if (no < drive) continue;
		t = points[i + 2];
		if (!(mark & 2)) end = t;
		offFrom = mark & 1 ? (offFrom ?? t) : null;
	}
	return offFrom !== null && t - offFrom >= RESTART_S ? end : null;
}

/**
 * The archive is read back this far first, and as a whole only where that gives
 * fewer than ENOUGH drives: a busy corridor holds years of fixes near the spot,
 * and the newest drives answer as well as all of them.
 */
const RECENT_MS = 400 * 86_400_000;
const ENOUGH = 10;

/**
 * The newest drives that passed the spot in this direction before `until`, with
 * their fixes from shortly before the pass to `onwardS` after it.
 */
export async function queryPassTracks(
	devices: DeviceRef[],
	at: { lng: number; lat: number; heading: number },
	until: Date,
	opts: { radiusM: number; limit: number; onwardS: number },
	signal?: AbortSignal
): Promise<PassTrack[]> {
	if (devices.length === 0) return [];
	const since = async (from: number) =>
		(
			await kmQueryLong<DeviceRef & { first: number; last: number; track: Buffer }>(
				tracksSql(),
				[
					devices.map((d) => d.serverId),
					devices.map((d) => d.deviceId),
					at.lng,
					at.lat,
					new Date(from).toISOString(),
					until.toISOString(),
					opts.radiusM,
					at.heading,
					opts.limit,
					opts.onwardS
				],
				{ signal, jit: false }
			)
		).rows;
	let rows = await since(until.getTime() - RECENT_MS);
	if (rows.length < ENOUGH) rows = await since(0);
	return rows.map(({ track, ...pass }) => {
		const points = wkbLine(track);
		const fixes = new Float64Array((points.length / 4) * 3);
		for (let i = 0; i < fixes.length; i++) fixes[i] = points[i + Math.floor(i / 3)];
		return { ...pass, fixes, end: driveEnd(points) };
	});
}
