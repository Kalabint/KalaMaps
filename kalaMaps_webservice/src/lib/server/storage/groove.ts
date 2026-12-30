/**
 * Groove: the device's own record over its past drives from today's first anchor
 * to its latest, read from km_pruned. The matching and the grooves are
 * liveGroove.ts; this is the read, in two steps. A traversal passes both those
 * anchors, so the probe finds only when the device moved within SEARCH_M of
 * either; the two are paired in time, and every fix from the one to the other is
 * read, because the matching needs consecutive fixes, standing ones and gaps
 * included. Ahead of the car only what the groove's members need past those
 * spans is read in addition (queryAheadFixes).
 *
 * COST. The probe is two GiST lookups on km_pruned_geom_idx (all devices) with
 * the device, time and speed checked on the rows they return. The second read
 * goes span by span through km_pruned_fix_idx (server_id, deviceid, fixtime)
 * and costs the fixes of the paired spans. OFFSET 0 in its LATERAL holds it to
 * that for any number of spans: as a plain join on the times, ten spans can be
 * enough for Postgres to scan the whole table instead. History stops at the
 * drive's own start: its anchor fixes are not their own past.
 */

import { kmQueryLong } from './kalamapsDb';
import {
	M_PER_DEG,
	MAX_SEG_S,
	PASS_MIN_KMH,
	spanLimitS,
	type Anchor,
	type RecordFix
} from '$lib/utils/liveGroove';

const KNOTS_TO_KMH = 1.852;
/** Probe radius, metres: wide, so that a line passing an anchor has an end found. */
export const SEARCH_M = 150;
/** Probe times at one end closer than this are one visit there, seconds. */
export const VISIT_JOIN_S = 600;

/**
 * The degree radius is planar, for the index: SEARCH_M in longitude degrees at
 * the anchor's latitude, which is at least SEARCH_M in latitude too.
 */
const PROBE_SQL = `
	WITH a(last, lon, lat, r) AS (
	  SELECT * FROM unnest($3::bool[], $4::float8[], $5::float8[], $6::float8[]))
	SELECT DISTINCT a.last, (extract(epoch FROM k.fixtime) * 1000)::float8 AS t
	FROM a JOIN km_pruned k
	  ON k.server_id = $1 AND k.deviceid = $2
	 AND ST_DWithin(k.geom, ST_SetSRID(ST_MakePoint(a.lon, a.lat), 4326), a.r)
	 AND k.fixtime < to_timestamp($7::float8 / 1000) AT TIME ZONE 'UTC'
	 AND k.speed * ${KNOTS_TO_KMH} > ${PASS_MIN_KMH}
	ORDER BY 2`;

const RECORD_SQL = `
	WITH w(n, lo, hi) AS (
	  SELECT n, to_timestamp(lo / 1000) AT TIME ZONE 'UTC', to_timestamp(hi / 1000) AT TIME ZONE 'UTC'
	  FROM unnest($3::float8[], $4::float8[]) WITH ORDINALITY AS u(lo, hi, n))
	SELECT w.n::int AS w,
	       (extract(epoch FROM k.fixtime) * 1000)::float8 AS t,
	       ST_X(k.geom) AS lon,
	       ST_Y(k.geom) AS lat,
	       (k.speed * ${KNOTS_TO_KMH})::float8 AS kmh
	FROM w CROSS JOIN LATERAL (
	  SELECT fixtime, geom, speed
	  FROM km_pruned
	  WHERE server_id = $1 AND deviceid = $2
	    AND fixtime BETWEEN w.lo AND w.hi
	    AND fixtime < to_timestamp($5::float8 / 1000) AT TIME ZONE 'UTC'
	  OFFSET 0) k
	ORDER BY k.fixtime`;

// The row estimate is off by orders of magnitude, which turns JIT on: compiling costs a good share of the read.
const opts = (signal?: AbortSignal) => ({ signal, jit: false });

async function readSpans(
	serverId: string,
	deviceId: number,
	spans: readonly [number, number][],
	beforeT: number,
	signal?: AbortSignal
): Promise<RecordFix[]> {
	const r = await kmQueryLong<Required<RecordFix>>(
		RECORD_SQL,
		[serverId, deviceId, spans.map((s) => s[0]), spans.map((s) => s[1]), beforeT],
		opts(signal)
	);
	return r.rows;
}

/** Ascending times as visits [first, last]: split where more than VISIT_JOIN_S apart. */
function visits(times: readonly number[]): [number, number][] {
	const out: [number, number][] = [];
	for (const t of times) {
		const v = out[out.length - 1];
		if (v && t - v[1] <= VISIT_JOIN_S * 1000) v[1] = t;
		else out.push([t, t]);
	}
	return out;
}

/**
 * The spans to read, disjoint and ascending, epoch ms: from the latest visit of
 * anchor 0 to each visit of the last anchor, where the second follows within
 * `limitS`. MAX_SEG_S is added at both ends for the far end of a line. `firsts`
 * and `lasts` are ascending probe times.
 */
export function spansOf(
	firsts: readonly number[],
	lasts: readonly number[],
	limitS: number
): [number, number][] {
	const pad = MAX_SEG_S * 1000;
	const starts = visits(firsts);
	const out: [number, number][] = [];
	let i = -1;
	for (const [from, to] of visits(lasts)) {
		while (i + 1 < starts.length && starts[i + 1][0] < to) i++;
		if (i < 0 || from - starts[i][1] > limitS * 1000) continue;
		const lo = starts[i][0] - pad;
		// Later spans can start before earlier ones end, never before they start.
		const prev = out[out.length - 1];
		if (prev && lo <= prev[1]) prev[1] = Math.max(prev[1], to + pad);
		else out.push([lo, to + pad]);
	}
	return out;
}

/**
 * The device's fixes, ascending, over its past drives between the first anchor
 * and the last, before `beforeT` (epoch ms).
 */
export async function queryAnchorPasses(
	serverId: string,
	deviceId: number,
	anchors: readonly Anchor[],
	beforeT: number,
	signal?: AbortSignal
): Promise<RecordFix[]> {
	const ends = [anchors[0], anchors[anchors.length - 1]];
	const probe = await kmQueryLong<{ last: boolean; t: number }>(
		PROBE_SQL,
		[
			serverId,
			deviceId,
			[false, true],
			ends.map((a) => a.lon),
			ends.map((a) => a.lat),
			ends.map((a) => SEARCH_M / (M_PER_DEG * Math.cos((a.lat * Math.PI) / 180))),
			beforeT
		],
		opts(signal)
	);
	const at = (last: boolean) => probe.rows.filter((r) => r.last === last).map((r) => r.t);
	const spans = spansOf(at(false), at(true), spanLimitS(anchors));
	if (!spans.length) return [];
	return readSpans(serverId, deviceId, spans, beforeT, signal);
}

/**
 * The parts of `windows` (epoch ms) outside the stretches `held` covers, disjoint
 * and ascending. `held` ascends; a stretch is the fixes of one `w`.
 */
export function unread(
	windows: readonly [number, number][],
	held: readonly RecordFix[]
): [number, number][] {
	const have: [number, number][] = [];
	let w: number | undefined;
	for (const f of held) {
		if (have.length && f.w === w) have[have.length - 1][1] = f.t;
		else have.push([f.t, f.t]);
		w = f.w;
	}
	const want: [number, number][] = [];
	for (const [lo, hi] of [...windows].sort((a, b) => a[0] - b[0])) {
		const prev = want[want.length - 1];
		if (prev && lo <= prev[1]) prev[1] = Math.max(prev[1], hi);
		else want.push([lo, hi]);
	}
	const out: [number, number][] = [];
	let i = 0;
	for (const [lo, hi] of want) {
		let from = lo;
		while (i < have.length && have[i][1] < from) i++;
		for (let j = i; j < have.length && have[j][0] <= hi; j++) {
			// A millisecond off the held ends: BETWEEN takes its bounds in.
			if (have[j][0] > from) out.push([from, have[j][0] - 1]);
			from = Math.max(from, have[j][1] + 1);
		}
		if (from <= hi) out.push([from, hi]);
	}
	return out;
}

/** `held` with the fixes of `windows` it lacks, ascending, without `w`; nothing is read twice. */
export async function queryAheadFixes(
	serverId: string,
	deviceId: number,
	windows: readonly [number, number][],
	held: readonly RecordFix[],
	beforeT: number,
	signal?: AbortSignal
): Promise<RecordFix[]> {
	const spans = unread(windows, held);
	const read = spans.length ? await readSpans(serverId, deviceId, spans, beforeT, signal) : [];
	return [...held, ...read]
		.map(({ t, lon, lat, kmh }) => ({ t, lon, lat, kmh }))
		.sort((a, b) => a.t - b.t);
}
