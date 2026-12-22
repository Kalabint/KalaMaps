/**
 * Groove: the device's own record around its past passes of a drive's anchors,
 * read from km_pruned. The matching and the grooves are liveGroove.ts; this is
 * the read, in two steps. The probe finds when the device moved within SEARCH_M
 * of an anchor; then every fix of the device around those times is read, because
 * the matching needs consecutive fixes, standing ones and gaps included.
 *
 * COST. The probe is one GiST lookup per anchor on km_pruned_geom_idx (all
 * devices) with the device, time and speed checked on the rows it returns, so it
 * costs anchors × fixes of every device within SEARCH_M of each. The second read
 * goes by km_pruned_fix_idx (server_id, deviceid, fixtime) and costs the fixes
 * in the windows.
 * History stops at the drive's own start: its anchor fixes are not their own past.
 */

import { kmQueryLong } from './kalamapsDb';
import {
	M_PER_DEG,
	MAX_SEG_S,
	PASS_MIN_KMH,
	type Anchor,
	type RecordFix
} from '$lib/utils/liveGroove';

const KNOTS_TO_KMH = 1.852;
/** Probe radius, metres: wide, so that a line passing an anchor has an end found. */
export const SEARCH_M = 150;
/** Probe times closer than this share a window: one trip, its record gap included, is read whole. */
export const WINDOW_JOIN_S = 600;

/**
 * The degree radius is planar, for the index: SEARCH_M in longitude degrees at
 * the anchor's latitude, which is at least SEARCH_M in latitude too.
 */
const PROBE_SQL = `
	WITH a(lon, lat, r) AS (
	  SELECT * FROM unnest($3::float8[], $4::float8[], $5::float8[]))
	SELECT DISTINCT (extract(epoch FROM k.fixtime) * 1000)::float8 AS t
	FROM a JOIN km_pruned k
	  ON k.server_id = $1 AND k.deviceid = $2
	 AND ST_DWithin(k.geom, ST_SetSRID(ST_MakePoint(a.lon, a.lat), 4326), a.r)
	 AND k.fixtime < to_timestamp($6::float8 / 1000) AT TIME ZONE 'UTC'
	 AND k.speed * ${KNOTS_TO_KMH} > ${PASS_MIN_KMH}
	ORDER BY 1`;

const RECORD_SQL = `
	WITH w(n, lo, hi) AS (
	  SELECT n, to_timestamp(lo / 1000) AT TIME ZONE 'UTC', to_timestamp(hi / 1000) AT TIME ZONE 'UTC'
	  FROM unnest($3::float8[], $4::float8[]) WITH ORDINALITY AS u(lo, hi, n))
	SELECT w.n AS w,
	       (extract(epoch FROM k.fixtime) * 1000)::float8 AS t,
	       ST_X(k.geom) AS lon,
	       ST_Y(k.geom) AS lat,
	       k.speed * ${KNOTS_TO_KMH} AS kmh
	FROM w JOIN km_pruned k
	  ON k.server_id = $1 AND k.deviceid = $2
	 AND k.fixtime BETWEEN w.lo AND w.hi
	 AND k.fixtime < to_timestamp($5::float8 / 1000) AT TIME ZONE 'UTC'
	ORDER BY k.fixtime`;

/**
 * Ascending probe times as disjoint [from, to] windows, epoch ms, each reaching
 * MAX_SEG_S past its times for the far end of a line that starts at one.
 */
export function windowsOf(times: readonly number[]): [number, number][] {
	const pad = MAX_SEG_S * 1000;
	const out: [number, number][] = [];
	let prev = -Infinity;
	for (const t of times) {
		if (t - prev <= WINDOW_JOIN_S * 1000) out[out.length - 1][1] = t + pad;
		else out.push([t - pad, t + pad]);
		prev = t;
	}
	return out;
}

/**
 * The device's fixes, ascending, around every past pass of an anchor, before
 * `beforeT` (epoch ms).
 */
export async function queryAnchorPasses(
	serverId: string,
	deviceId: number,
	anchors: readonly Anchor[],
	beforeT: number,
	signal?: AbortSignal
): Promise<RecordFix[]> {
	// The row estimate is off by orders of magnitude, which turns JIT on: compiling costs a good share of the read.
	const opts = { signal, jit: false };
	const probe = await kmQueryLong<{ t: number }>(
		PROBE_SQL,
		[
			serverId,
			deviceId,
			anchors.map((a) => a.lon),
			anchors.map((a) => a.lat),
			anchors.map((a) => SEARCH_M / (M_PER_DEG * Math.cos((a.lat * Math.PI) / 180))),
			beforeT
		],
		opts
	);
	const windows = windowsOf(probe.rows.map((row) => row.t));
	if (!windows.length) return [];
	const r = await kmQueryLong<{ w: string; t: number; lon: number; lat: number; kmh: number }>(
		RECORD_SQL,
		[serverId, deviceId, windows.map((w) => w[0]), windows.map((w) => w[1]), beforeT],
		opts
	);
	return r.rows.map((row) => ({
		w: Number(row.w),
		t: row.t,
		lon: Number(row.lon),
		lat: Number(row.lat),
		kmh: Number(row.kmh)
	}));
}
