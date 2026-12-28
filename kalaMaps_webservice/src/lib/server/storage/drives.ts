/**
 * Drives — the trip list behind /statistics/drives. Trips are Pulse's
 * (keptTrips.ts: gap-split, movement-gated runs over km_pruned at full
 * detail); this module adds the long-range day timeline that picks the window,
 * and the engine figures an OBD tracker reports alongside.
 *
 * LAZY LOADING. The page reads one bounded window at a time, newest first, and
 * asks for the next as the list scrolls. A trip that crosses a window edge must
 * come back whole and exactly once, so the read is padded by EDGE_PAD_S on
 * both sides and only trips STARTING inside [from, to) are kept: the window
 * below owns a trip that started before `from`, and a trip that runs past `to`
 * is still complete. A run longer than the pad without one TRIP_GAP_S silence
 * comes back cut at the pad edge; `cut` marks it.
 */

import { ENGINE_ATTRS } from '$lib/shared/engineAttrs';
import { kmQueryLong } from './kalamapsDb';
import { TRIP_GAP_S, type PulseTrip } from './pulse';
import { queryKeptTrips } from './keptTrips';

/** Padding around a list window, seconds. */
const EDGE_PAD_S = 6 * 3600;

/**
 * Tier the timeline counts. 7 = points the 128 m distance decimation kept, so a
 * day's count follows the ground covered and ignores dwell beads, while a trip
 * reaching Pulse's MIN_TRIP_EXTENT_M still leaves a point: the page skips days with none
 * when it pages back through a range. Activity for the strip, not a distance.
 */
const TIMELINE_TIER = 7;

export type Drive = PulseTrip & { cut: boolean };

/**
 * Index-only scan of km_pruned_d7_idx (server_id, deviceid, d_log2, fixtime). A
 * device's whole life is hundreds of thousands of rows, so they are counted per
 * quarter hour first and only those turned into local days: every zone offset
 * since 1972 is a whole number of quarter hours, and converting and sorting
 * each row costs more than reading it.
 */
const TIMELINE_SQL = `
	SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(n)::int AS n
	FROM (
		SELECT ((quarter AT TIME ZONE 'UTC') AT TIME ZONE $1)::date AS day, n
		FROM (
			SELECT date_bin('15 minutes', fixtime, timestamp '2000-01-01') AS quarter,
			       count(*) AS n
			FROM km_pruned
			WHERE server_id = $2 AND deviceid = $3 AND d_log2 >= ${TIMELINE_TIER}
			GROUP BY 1
		) quarters
	) days
	GROUP BY days.day
	ORDER BY days.day`;

/** [local day, tier-9 point count] for every day the device has any. */
export async function queryDriveTimeline(
	timeZone: string,
	serverId: string,
	deviceId: number
): Promise<[string, number][]> {
	const r = await kmQueryLong<{ day: string; n: number }>(TIMELINE_SQL, [
		timeZone,
		serverId,
		deviceId
	]);
	return r.rows.map((row) => [String(row.day), Number(row.n)]);
}

/** Trips STARTING in [from, to), newest first; see the header for the padding. */
export async function queryDrives(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<Drive[]> {
	const padFrom = new Date(from.getTime() - EDGE_PAD_S * 1000);
	const padTo = new Date(to.getTime() + EDGE_PAD_S * 1000);
	const trips = await queryKeptTrips(timeZone, serverId, deviceId, padFrom, padTo);
	// Ended within one trip gap of a padded edge in the past: the run may go on.
	const edge = padTo.getTime() <= Date.now() ? padTo.getTime() - TRIP_GAP_S * 1000 : Infinity;
	const drives = trips
		.filter((t) => t.startedAt >= from.getTime() && t.startedAt < to.getTime())
		.map((t) => ({ ...t, cut: t.endedAt > edge }))
		.reverse();
	return drives;
}

/** Engine channels a drive chart can draw, in display order; ignition is a boolean attribute, served as 1/0. */
export const SERIES_KEYS = [
	['rpm', ...ENGINE_ATTRS.rpm],
	['coolant', ...ENGINE_ATTRS.coolant],
	['throttle', ...ENGINE_ATTRS.throttle],
	['load', ...ENGINE_ATTRS.load],
	['fuelRate', 'io60'],
	['volts', 'power'],
	['ignition', 'ignition']
] as const;
export type SeriesKey = 'kmh' | (typeof SERIES_KEYS)[number][0];

/**
 * Every pruned row of one window as columns: t (epoch ms), kmh, and each engine
 * channel the rows carry (null where a row lacks it). All tiers, so the chart
 * keeps the drive's extremes.
 */
export async function queryDriveSeries(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<Partial<Record<'t' | SeriesKey, (number | null)[]>>> {
	const cols = SERIES_KEYS.map(([k, ...attrs]) => {
		const reads = attrs.map((a) => `a."${a}"`);
		const v = reads.length > 1 ? `COALESCE(${reads.join(', ')})` : reads[0];
		return `CASE ${v} WHEN 'true' THEN 1 WHEN 'false' THEN 0 ELSE (${v})::float8 END::float8 AS "${k}"`;
	}).join(', ');
	const fields = SERIES_KEYS.flatMap(([, ...attrs]) => attrs.map((a) => `"${a}" text`)).join(', ');
	const r = await kmQueryLong<Record<string, number | null>>(
		// json_to_record parses a row's text once; `->>` on a cast in a subquery parses it per read
		`SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t,
		        round((COALESCE(speed, 0) * 1.852)::numeric, 1)::float8 AS kmh, ${cols}
		 FROM km_pruned LEFT JOIN LATERAL json_to_record(attributes::json) AS a(${fields}) ON true
		 WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3 AND fixtime <= $4
		 ORDER BY t`,
		[serverId, deviceId, from.toISOString(), to.toISOString()]
	);
	const out: Partial<Record<'t' | SeriesKey, (number | null)[]>> = {
		t: r.rows.map((row) => Number(row.t)),
		kmh: r.rows.map((row) => row.kmh)
	};
	for (const [k] of SERIES_KEYS) {
		const col = r.rows.map((row) => row[k]);
		if (col.some((v) => v !== null)) out[k] = col;
	}
	return out;
}

/**
 * One drive against the device's own earlier passes of the same route: the
 * pass matching, every constant measured.
 * A pass counts when it covers MIN_COVER of the drive's res-10 cells, in the
 * same direction (rank correlation of cell order above MIN_RHO) and at the same
 * pace (median moving speed within PACE_RATIO). Walking and driving the same
 * streets are two populations; pooled, their spread hides any difference.
 */
const CMP_RES = 10;
const CMP_GAP_MS = 300_000;
const MIN_COVER = 0.6;
const MIN_RHO = 0.5;
const PACE_RATIO = 1.5;
/** Speed (km/h) above which a fix counts toward the median moving speed. */
const MOVING_MIN_KMH = 1.5;

export interface DriveCompare {
	/** Earlier passes that matched. */
	n: number;
	/** This drive and the median pass, minutes, over the cells they share. */
	thisMin: number;
	usualMin: number | null;
	/** Passes this drive was faster than. */
	fasterThan: number;
	/** Median moving speed of this drive, km/h: the pace the passes were matched on. */
	paceKmh: number;
}

interface Fix {
	t: number;
	c: string;
	kmh: number;
	lon: number;
	lat: number;
}

const CORRIDOR_DRIVE_SQL = `
	SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t,
	       h3_latlng_to_cell(geom::point, ${CMP_RES})::bigint::text AS c,
	       COALESCE(speed, 0)::float8 * 1.852 AS kmh, ST_X(geom) AS lon, ST_Y(geom) AS lat
	FROM km_pruned
	WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3 AND fixtime <= $4
	ORDER BY fixtime`;

/**
 * The device's history inside the drive's cells: one index probe per cell box
 * (km_pruned_geom_d5; d_log2 >= 5 is a literal so the partial index matches).
 * The box is how fuposta builds cell geometry too (ingestor.sql).
 */
const CORRIDOR_HISTORY_SQL = `
	SELECT (extract(epoch FROM h.fixtime) * 1000)::float8 AS t, u.cb::text AS c,
	       COALESCE(h.speed, 0)::float8 * 1.852 AS kmh, ST_X(h.geom) AS lon, ST_Y(h.geom) AS lat
	FROM unnest($3::bigint[]) AS u(cb)
	CROSS JOIN LATERAL (
		SELECT p.fixtime, p.speed, p.geom FROM km_pruned p
		WHERE p.server_id = $1 AND p.deviceid = $2 AND p.d_log2 >= 5
		  AND p.geom && ST_SetSRID(h3_cell_to_boundary(u.cb::h3index)::geometry, 4326)
		  AND h3_latlng_to_cell(p.geom::point, ${CMP_RES}) = u.cb::h3index
	) h
	ORDER BY h.fixtime`;

export async function queryDriveCompare(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<DriveCompare | null> {
	const toFix = (r: Record<string, unknown>): Fix => ({
		t: Number(r.t),
		c: String(r.c),
		kmh: Number(r.kmh),
		lon: Number(r.lon),
		lat: Number(r.lat)
	});
	const drive = (
		await kmQueryLong(CORRIDOR_DRIVE_SQL, [
			serverId,
			deviceId,
			from.toISOString(),
			to.toISOString()
		])
	).rows.map(toFix);
	if (drive.length < 8) return null;

	const cidx = new Map<string, number>();
	for (const f of drive) if (!cidx.has(f.c)) cidx.set(f.c, cidx.size);
	const seq = [...cidx.keys()];
	const pace = median(drive.filter((f) => f.kmh > MOVING_MIN_KMH).map((f) => f.kmh));
	if (pace === null) return null;
	const driveFirst = firstArrivals(drive, cidx);

	const history = (await kmQueryLong(CORRIDOR_HISTORY_SQL, [serverId, deviceId, seq])).rows.map(
		toFix
	);
	const passes: number[] = []; // this drive's time / the pass's time, over shared cells
	for (const run of splitRuns(history)) {
		if (run.length < 8 || run[run.length - 1].t - run[0].t < 60_000) continue;
		if (run[0].t >= from.getTime() - 1000 && run[run.length - 1].t <= to.getTime() + 1000) continue;
		const order = run.map((f) => cidx.get(f.c)!);
		if (new Set(order).size / seq.length < MIN_COVER) continue;
		if (rankCorrelation(order) <= MIN_RHO) continue;
		if (pathM(run) < 200) continue;
		const v = median(run.filter((f) => f.kmh > MOVING_MIN_KMH).map((f) => f.kmh));
		if (v === null || v < pace / PACE_RATIO || v > pace * PACE_RATIO) continue;
		const first = firstArrivals(run, cidx);
		const shared = [...first.keys()].filter((i) => driveFirst.has(i));
		if (shared.length < 3) continue;
		const a = Math.min(...shared);
		const b = Math.max(...shared);
		const theirs = first.get(b)! - first.get(a)!;
		const ours = driveFirst.get(b)! - driveFirst.get(a)!;
		if (theirs <= 0 || ours <= 0) continue;
		passes.push(ours / theirs);
	}
	const thisMin = (drive[drive.length - 1].t - drive[0].t) / 60_000;
	const ratio = median(passes);
	return {
		n: passes.length,
		thisMin: Math.round(thisMin * 10) / 10,
		usualMin: ratio === null ? null : Math.round((thisMin / ratio) * 10) / 10,
		fasterThan: passes.filter((r) => r < 1).length,
		paceKmh: Math.round(pace)
	};
}

function median(v: number[]): number | null {
	if (!v.length) return null;
	const s = [...v].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Consecutive fixes no more than CMP_GAP_MS apart. */
function splitRuns(fixes: Fix[]): Fix[][] {
	const out: Fix[][] = [];
	for (const f of fixes) {
		const run = out[out.length - 1];
		if (run && f.t - run[run.length - 1].t <= CMP_GAP_MS) run.push(f);
		else out.push([f]);
	}
	return out;
}

/** First time a run reaches each of the drive's cells, by the cell's index. */
function firstArrivals(fixes: Fix[], cidx: Map<string, number>): Map<number, number> {
	const out = new Map<number, number>();
	for (const f of fixes) {
		const i = cidx.get(f.c);
		if (i !== undefined && !out.has(i)) out.set(i, f.t);
	}
	return out;
}

/** Pearson correlation of the order's ranks with time order (Spearman). */
function rankCorrelation(order: number[]): number {
	const n = order.length;
	const byValue = order.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const rank = new Array<number>(n);
	byValue.forEach(([, i], r) => (rank[i] = r));
	const mean = (n - 1) / 2;
	let num = 0;
	let den = 0;
	for (let i = 0; i < n; i++) {
		num += (rank[i] - mean) * (i - mean);
		den += (i - mean) ** 2;
	}
	return den === 0 ? 0 : num / den;
}

function pathM(fixes: Fix[]): number {
	let m = 0;
	for (let i = 1; i < fixes.length; i++) {
		const a = fixes[i - 1];
		const b = fixes[i];
		const x = (b.lon - a.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
		const y = (b.lat - a.lat) * 110_540;
		m += Math.hypot(x, y);
	}
	return m;
}
