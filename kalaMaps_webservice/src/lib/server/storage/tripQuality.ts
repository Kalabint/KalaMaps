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
/**
 * The most points a corridor is read from. A much used road has thousands within
 * 25 m; the index hands out any 150 of them, which moves the median offset of a
 * drive by 2 cm in the median of 213 real drives (docs/design/drives.md).
 */
const OFFSET_MAX_POINTS = 150;
/** Metres per degree of latitude on the sphere ST_DistanceSphere measures on. */
const DEG_M = 111_195;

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
		// Scatter is measured on the plane at the fix's latitude (x, y in degrees, u the
		// chord, v the fix from its start). `med` is materialised: inlined, the planner,
		// which expects one row of a window, sorts all of them again for every row.
		`
		WITH f AS (
			SELECT fixtime, geom AS g, ST_X(geom) AS x, ST_Y(geom) AS y
			FROM km_pruned
			WHERE server_id = $1 AND deviceid = $2
			  AND fixtime >= $3::timestamptz AND fixtime <= $4::timestamptz
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		),
		s AS (
			SELECT x, y, ST_DistanceSphere(g, lag(g) OVER w) AS dm,
			       lag(x) OVER w AS px, lag(y) OVER w AS py, lead(x) OVER w AS nx, lead(y) OVER w AS ny,
			       extract(epoch FROM fixtime - lag(fixtime) OVER w)::float8  AS dt,
			       extract(epoch FROM lead(fixtime) OVER w - fixtime)::float8 AS dt_next
			FROM f
			WINDOW w AS (ORDER BY fixtime)
		),
		d AS (SELECT *, lead(dm) OVER () AS dm_next, ${DEG_M} * cosd(y) AS k FROM s),
		med AS MATERIALIZED (
			SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY dt) AS m FROM d WHERE dt > 0
		),
		v AS (
			SELECT *, (nx - px) * k AS ux, (ny - py) * ${DEG_M} AS uy,
			       (x - px) * k AS vx, (y - py) * ${DEG_M} AS vy
			FROM d
		)
		SELECT
			count(*)::int                                                     AS fixes,
			count(*) FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M})::int AS gaps,
			sum(dt)  FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M}) AS gap_s,
			sum(dm)  FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M}) AS gap_m,
			sum(dm)                                                           AS total_m,
			max(dt)  FILTER (WHERE dt >= greatest(${GAP_MIN_S}, 10 * med.m) AND dm >= ${GAP_MIN_M}) AS longest_s,
			-- Distance from the fix to the segment between its neighbours.
			percentile_cont(0.9) WITHIN GROUP (ORDER BY
				|/ ((vx - ux * least(greatest(coalesce((vx * ux + vy * uy) / nullif(ux * ux + uy * uy, 0), 0), 0), 1)) ^ 2
				  + (vy - uy * least(greatest(coalesce((vx * ux + vy * uy) / nullif(ux * ux + uy * uy, 0), 0), 0), 1)) ^ 2))
				FILTER (WHERE dt <= 5 AND dt_next <= 5 AND dm >= 3 AND dm_next >= 3) AS scatter_p90
		FROM v, med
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
				SELECT count(*) AS n, avg(ST_X(near.geom)) AS cx, avg(ST_Y(near.geom)) AS cy
				FROM (
					SELECT q.geom
					FROM km_pruned q
					WHERE ST_DWithin(q.geom, p.g, ${OFFSET_RADIUS_DEG})
					  AND NOT (q.server_id = $1 AND q.deviceid = $2
					           AND q.fixtime >= $3::timestamptz AND q.fixtime <= $4::timestamptz)
					  AND abs(((q.course - degrees(p.crs))::numeric + 540) % 360 - 180) < 30
					LIMIT ${OFFSET_MAX_POINTS}
				) near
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
