import { kmQueryLong } from './kalamapsDb';
import { TRIP_GAP_S } from './pulse';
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
 * Longest segment still read as a drive. Past it, the line is a tunnel or a
 * dropout bridged by the pruner and would claim passes along kilometres nobody
 * was seen on. Measured p99 of kept-fix spacing on a busy corridor: 36-784 m.
 */
const SEG_MAX_M = 1000;

/**
 * Candidate fixes are searched this far out: a segment of SEG_MAX_M that passes
 * within `radius` of the spot has an end within radius + SEG_MAX_M / 2 of it.
 */
const SEARCH_PAD_M = SEG_MAX_M / 2;

export const MAX_RADIUS_M = 100;
export const DEFAULT_RADIUS_M = 15;
export const MAX_PAGE = 200;

export interface Pass {
	serverId: string;
	deviceId: number;
	/** First and last time a segment of this run was nearest the spot. */
	first: string;
	last: string;
	/** Mean speed of the crossing segments (km/h); null when their fixes share a timestamp. */
	kmh: number | null;
}

export interface PassesResult {
	total: number;
	passes: Pass[];
}

// Parameters: $1 server ids, $2 device ids (paired), $3 lng, $4 lat, $5 from,
// $6 to, $7 radius m, $8 limit, $9 offset. fixtime is naive UTC.
const SQL = `
WITH want AS (SELECT * FROM unnest($1::text[], $2::bigint[]) AS u(server_id, deviceid)),
pt AS (SELECT ST_SetSRID(ST_MakePoint($3::float8, $4::float8), 4326) AS g),
-- Fixes near the spot, through the GiST index. The window is padded by one gap
-- so a segment whose near end falls just outside the range is still found.
cand AS (
	SELECT p.server_id, p.deviceid, p.fixtime
	FROM km_pruned p
	JOIN want w ON w.server_id = p.server_id AND w.deviceid = p.deviceid, pt
	WHERE p.geom && ST_MakeEnvelope(
	        $3::float8 - ($7::float8 + ${SEARCH_PAD_M}) / (111320 * cos(radians($4::float8))),
	        $4::float8 - ($7::float8 + ${SEARCH_PAD_M}) / 111320,
	        $3::float8 + ($7::float8 + ${SEARCH_PAD_M}) / (111320 * cos(radians($4::float8))),
	        $4::float8 + ($7::float8 + ${SEARCH_PAD_M}) / 111320, 4326)
	  AND p.fixtime >= $5::timestamp - interval '${TRIP_GAP_S} s'
	  AND p.fixtime <= $6::timestamp + interval '${TRIP_GAP_S} s'
	  AND ST_DWithin(p.geom::geography, pt.g::geography, $7::float8 + ${SEARCH_PAD_M})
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
	GROUP BY server_id, deviceid, v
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
	       CASE WHEN s.b_t > s.a_t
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
	  AND ST_Length(l.line::geography) <= ${SEG_MAX_M}
	  AND ST_DWithin(l.line::geography, pt.g::geography, $7::float8)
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
)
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
		SQL,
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
