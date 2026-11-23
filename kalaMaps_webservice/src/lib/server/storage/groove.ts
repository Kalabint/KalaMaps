/**
 * Groove: the device's own past passes of a drive's anchors, read from
 * km_pruned. The matching and the grooves are liveGroove.ts; this is the read.
 *
 * COST. One GiST probe per anchor on km_pruned_geom_idx (all devices) with
 * the device, time, speed and heading checked on the rows it returns, so a
 * request costs anchors × fixes of every device within MATCH_M of each. History
 * stops at the drive's own start: its anchor fixes are not their own past.
 */

import { kmQueryLong } from './kalamapsDb';
import {
	HEADING_TOL_DEG,
	MATCH_M,
	PASS_MIN_KMH,
	type Anchor,
	type PassRow
} from '$lib/utils/liveGroove';

const KNOTS_TO_KMH = 1.852;
const M_PER_DEG = 111_320;

/**
 * The degree radius is the planar prefilter for the index: MATCH_M in longitude
 * degrees at the anchor's latitude, which is at least MATCH_M in latitude too.
 */
const PASSES_SQL = `
	WITH a(i, lon, lat, h, r) AS (
	  SELECT * FROM unnest($3::int[], $4::float8[], $5::float8[], $6::float8[], $7::float8[]))
	SELECT a.i,
	       extract(epoch FROM k.fixtime) * 1000 AS t,
	       ST_Distance(k.geom::geography, ST_SetSRID(ST_MakePoint(a.lon, a.lat), 4326)::geography) AS d
	FROM a JOIN km_pruned k
	  ON k.server_id = $1 AND k.deviceid = $2
	 AND ST_DWithin(k.geom, ST_SetSRID(ST_MakePoint(a.lon, a.lat), 4326), a.r)
	 AND ST_DWithin(k.geom::geography, ST_SetSRID(ST_MakePoint(a.lon, a.lat), 4326)::geography, ${MATCH_M})
	 AND k.fixtime < to_timestamp($8::float8 / 1000) AT TIME ZONE 'UTC'
	 AND k.speed * ${KNOTS_TO_KMH} > ${PASS_MIN_KMH}
	 AND k.course IS NOT NULL
	 AND abs(((k.course - a.h + 540)::numeric % 360) - 180) < ${HEADING_TOL_DEG}`;

/** Every past fix of the device that passes an anchor, before `beforeT` (epoch ms). */
export async function queryAnchorPasses(
	serverId: string,
	deviceId: number,
	anchors: readonly Anchor[],
	beforeT: number,
	signal?: AbortSignal
): Promise<PassRow[]> {
	const r = await kmQueryLong<{ i: number; t: number; d: number }>(
		PASSES_SQL,
		[
			serverId,
			deviceId,
			anchors.map((_, i) => i),
			anchors.map((a) => a.lon),
			anchors.map((a) => a.lat),
			anchors.map((a) => a.h),
			anchors.map((a) => MATCH_M / (M_PER_DEG * Math.cos((a.lat * Math.PI) / 180))),
			beforeT
		],
		// The row estimate is off by orders of magnitude, which turns JIT on: ~150 ms of compiling a 0.7 s read.
		{ signal, jit: false }
	);
	return r.rows.map((row) => ({ i: Number(row.i), t: Number(row.t), d: Number(row.d) }));
}
