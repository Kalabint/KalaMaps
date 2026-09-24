import { kmQueryLong } from './kalamapsDb';

import type { TripQuality } from '$lib/utils/tripQuality';

// Read from km_pruned at full detail (every d_log2 level): it keeps every fix
// that is not a spike or a duplicate and only tags the LOD levels, so its steps
// are the device's steps.

/** A step this long (s) and this far (m) is a signal gap, not a sparse cadence. */
const GAP_MIN_S = 30;
const GAP_MIN_M = 200;
/** Moving fixes sampled for the corridor offset; 200 cost ~0.27 s on a 7 h trip. */
const OFFSET_SAMPLES = 200;
/** Neighbourhood of a fix in which other traversals make up its corridor (degrees, ~25 m). */
const OFFSET_RADIUS_DEG = 0.00025;
/** Other traversals' points a corridor needs before an offset is read from it. */
const OFFSET_MIN_POINTS = 10;

export async function queryTripQuality(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<TripQuality | null> {
	const [r, off] = await Promise.all([
		queryGaps(serverId, deviceId, from, to),
		queryOffset(serverId, deviceId, from, to)
	]);
	const row = r.rows[0];
	if (!row || row.fixes < 2) return null;
	const o = off.rows[0];
	return {
		fixes: row.fixes,
		gaps: row.gaps,
		gapS: row.gap_s ?? 0,
		gapShare: row.total_m ? (row.gap_m ?? 0) / row.total_m : 0,
		longestGapS: row.longest_s ?? 0,
		scatterP90M: row.scatter_p90,
		offsetP50M: o?.p50 ?? null,
		offsetP90M: o?.p90 ?? null
	};
}

function queryGaps(serverId: string, deviceId: number, from: Date, to: Date) {
	return kmQueryLong<{
		fixes: number;
		gaps: number;
		gap_s: number | null;
		gap_m: number | null;
		total_m: number | null;
		longest_s: number | null;
		scatter_p90: number | null;
	}>(
		`
		WITH s AS (
			SELECT fixtime, geom AS g,
			       lag(geom)  OVER w AS pg, lead(geom) OVER w AS ng,
			       extract(epoch FROM fixtime - lag(fixtime) OVER w)::float8  AS dt,
			       extract(epoch FROM lead(fixtime) OVER w - fixtime)::float8 AS dt_next
			FROM km_pruned
			WHERE server_id = $1 AND deviceid = $2
			  AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			WINDOW w AS (ORDER BY fixtime)
		),
		d AS (
			SELECT *, ST_DistanceSphere(g, pg) AS dm, ST_DistanceSphere(g, ng) AS dm_next FROM s
		),
		med AS (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY dt) AS m FROM d WHERE dt > 0)
		SELECT
			count(*)::int                                                     AS fixes,
			count(*) FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M})::int AS gaps,
			sum(dt)  FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M}) AS gap_s,
			sum(dm)  FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M}) AS gap_m,
			sum(dm)                                                           AS total_m,
			max(dt)  FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M}) AS longest_s,
			percentile_cont(0.9) WITHIN GROUP (ORDER BY
				ST_Distance(g::geography, ST_MakeLine(pg, ng)::geography))
				FILTER (WHERE dt <= 5 AND dt_next <= 5 AND dm >= 3 AND dm_next >= 3) AS scatter_p90
		FROM d, med
		GROUP BY med.m`,
		[serverId, deviceId, from.toISOString(), to.toISOString()]
	);
}

/**
 * Lateral offset of the trip from its known corridor: for sampled moving fixes,
 * the distance across the fix's course to the centroid of other traversals'
 * points (km_pruned, any device, outside this window) within ~25 m and heading
 * the same way (+-30 deg).
 */
function queryOffset(serverId: string, deviceId: number, from: Date, to: Date) {
	return kmQueryLong<{ p50: number | null; p90: number | null }>(
		`
		WITH p AS (
			SELECT ST_X(geom) AS lon, ST_Y(geom) AS lat, radians(course) AS crs, geom AS g,
			       row_number() OVER (ORDER BY fixtime) AS rn, count(*) OVER () AS tot
			FROM km_pruned
			WHERE server_id = $1 AND deviceid = $2
			  AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			  AND speed * 1.852 > 20
		),
		o AS (
			SELECT abs((c.cx - p.lon) * 111320 * cos(radians(p.lat)) * cos(p.crs)
			         - (c.cy - p.lat) * 110540 * sin(p.crs)) AS d
			FROM p CROSS JOIN LATERAL (
				SELECT count(*) AS n, avg(ST_X(q.geom)) AS cx, avg(ST_Y(q.geom)) AS cy
				FROM km_pruned q
				WHERE ST_DWithin(q.geom, p.g, ${OFFSET_RADIUS_DEG})
				  AND NOT (q.server_id = $1 AND q.deviceid = $2
				           AND q.fixtime >= $3::timestamptz AND q.fixtime <= $4::timestamptz)
				  AND abs(((q.course - degrees(p.crs))::numeric + 540) % 360 - 180) < 30
			) c
			WHERE p.rn % greatest(1, ceil(p.tot / ${OFFSET_SAMPLES}.0)::int) = 0
			  AND c.n >= ${OFFSET_MIN_POINTS}
		)
		SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY d) AS p50,
		       percentile_cont(0.9) WITHIN GROUP (ORDER BY d) AS p90
		FROM o`,
		[serverId, deviceId, from.toISOString(), to.toISOString()]
	);
}
