/**
 * Drives — the trip list behind /insights/drives. Trips are Pulse's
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

import { knownHeights } from '$lib/shared/height';
import {
	driveAlarms,
	type AlarmFix,
	type AlarmNote,
	type DriveAlarm
} from '$lib/shared/driveAlarms';
import { DRIVE_ROWS, type DriveSeries } from '$lib/shared/engineAttrs';
import { kmQueryLong, queryTripStats, resolveTripExtent, type TripStats } from './kalamapsDb';
import { TRIP_GAP_S, pulseTripOf, type PulseTrip } from './pulse';
import { queryKeptTrips, queryTripRows } from './keptTrips';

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
 * Index-only scan of km_pruned_d7_i (server_id, deviceid, d_log2, fixtime). A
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

/**
 * Read to each side of a run for queryDriveAt: the beads that begin or end it,
 * which resolveTripExtent trims off and the trip rule counts.
 */
const RUN_PAD_MS = 3600_000;

/** What an instant belongs to: a drive as the list cuts it, else the run of fixes around it. */
export interface DriveAt {
	from: Date;
	to: Date;
	truncated: boolean;
	/** null: the list has no drive there. */
	drive: PulseTrip | null;
}

/** A tile carries whole seconds, so a tap on a drive's first fix can lie just before it. */
const TAP_SLACK_MS = 1000;

/**
 * The drive of the list around `at`; the run between two silences of `gapS`
 * where the list has none, or where another silence than the list's is asked
 * for. A drive never crosses a silence of TRIP_GAP_S, so the run's drives are
 * the list's.
 */
export async function queryDriveAt(
	serverId: string,
	deviceId: number,
	at: Date,
	gapS: number = TRIP_GAP_S
): Promise<DriveAt | null> {
	const run = await resolveTripExtent(serverId, deviceId, at, gapS);
	if (!run) return null;
	if (gapS !== TRIP_GAP_S) return { ...run, drive: null };
	const rows = await queryTripRows(
		serverId,
		deviceId,
		new Date(run.from.getTime() - RUN_PAD_MS),
		new Date(run.to.getTime() + RUN_PAD_MS)
	);
	const ms = at.getTime();
	const hit = rows.find(
		(r) => ms >= r.started_at - TAP_SLACK_MS && ms <= r.ended_at + TAP_SLACK_MS
	);
	// A drive of one fix (its distance lies in stand rows) has no window to open.
	if (!hit || hit.ended_at - hit.started_at < 1000) return { ...run, drive: null };
	const drive = pulseTripOf({ ...hit, day: '' });
	return {
		from: new Date(drive.startedAt),
		to: new Date(drive.endedAt),
		truncated: run.truncated,
		drive
	};
}

/**
 * The list's drive that is exactly [from, to], null for any other window. A
 * window's own chords are not a drive's: the list also counts what lies on its
 * first fix's way in and in its stands' rows, so a page that shows one drive
 * takes its figures from here.
 */
export async function queryWindowDrive(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<DriveAt | null> {
	const at = await queryDriveAt(serverId, deviceId, from);
	const drive = at?.drive;
	const same =
		drive &&
		Math.abs(drive.startedAt - from.getTime()) <= TAP_SLACK_MS &&
		Math.abs(drive.endedAt - to.getTime()) <= TAP_SLACK_MS;
	return same ? at : null;
}

/** queryTripStats of a window, with the list's figures where the window is a drive of it. */
export async function queryWindowStats(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<TripStats | null> {
	const drive = await queryWindowDrive(serverId, deviceId, from, to);
	return queryDriveStats(serverId, deviceId, drive ?? { from, to, truncated: false, drive: null });
}

/**
 * The totals of queryDriveAt's window. A drive's distance, time and top speed are
 * the list's: it counts the chords of its stands' rows and leaves out speeds of
 * poor accuracy, which a sum over [from, to] does not.
 */
export async function queryDriveStats(
	serverId: string,
	deviceId: number,
	{ from, to, drive }: DriveAt
): Promise<TripStats | null> {
	if (!drive) return queryTripStats(serverId, deviceId, from, to);
	// from and to are rounded to the millisecond; the fixes are finer.
	const s = await queryTripStats(
		serverId,
		deviceId,
		new Date(from.getTime() - 1),
		new Date(to.getTime() + 1)
	);
	if (!s) return null;
	const distanceKm = drive.distanceM / 1000;
	const per = (seconds: number) => (seconds > 0 ? (distanceKm / seconds) * 3600 : 0);
	return {
		...s,
		distanceKm,
		durationS: drive.durationS,
		maxKmh: drive.maxKmh,
		avgKmh: per(drive.durationS),
		avgMovingKmh: per(s.movingS)
	};
}

/** The rows read from a position's attributes; ignition is a boolean one, served as 1/0. */
const FROM_ATTRS = DRIVE_ROWS.flatMap((r) => ('attrs' in r ? [r] : []));
const LISTED = FROM_ATTRS.flatMap((r) => [...r.attrs]);
/** More names than this in one drive are not offered. */
const MAX_OTHERS = 64;

/** A note's own time: its kept row's, less the whole seconds it stores. */
const NOTE_T = `p.fixtime - make_interval(secs => (n.value->>1)::float8)`;
/**
 * The value notes (pruner/value_notes.py) of one window, one row per value: those
 * whose raw fix is gone. The first kept row past the window owns its last stretch.
 * Codes ("event=", "alarm=") are no curve.
 */
const NOTES_SQL = `
	SELECT (extract(epoch FROM ${NOTE_T}) * 1000)::float8 AS t,
	       rtrim(n.key, '<>') AS key, (n.value->>0)::float8 AS v
	FROM (
		SELECT fixtime, att_compressed FROM km_pruned
		WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3 AND fixtime <= $4
		UNION ALL
		(SELECT fixtime, att_compressed FROM km_pruned
		 WHERE server_id = $1 AND deviceid = $2 AND fixtime > $4 ORDER BY fixtime LIMIT 1)
	) p
	CROSS JOIN LATERAL jsonb_each(p.att_compressed) AS n
	WHERE right(n.key, 1) <> '=' AND ${NOTE_T} >= $3 AND ${NOTE_T} <= $4
	  AND NOT EXISTS (SELECT 1 FROM km_positions r
	      WHERE r.server_id = $1 AND r.deviceid = $2 AND r.is_spike IS NOT TRUE
	        AND r.fixtime BETWEEN ${NOTE_T} - interval '0.5 s' AND ${NOTE_T} + interval '0.5 s')
	ORDER BY t`;

/** The window's fixes, the raw row where both tables hold it (spikes left out). */
const storedSql = (columns: string, kept = columns) => {
	const window = `server_id = $1 AND deviceid = $2 AND fixtime >= $3 AND fixtime <= $4`;
	return `(SELECT ${columns} FROM km_positions
		 WHERE ${window} AND is_spike IS NOT TRUE
		 UNION ALL
		 SELECT ${kept} FROM km_pruned p
		 WHERE ${window} AND NOT EXISTS (SELECT 1 FROM km_positions r
		   WHERE r.server_id = p.server_id AND r.deviceid = p.deviceid AND r.id = p.id))`;
};

/** Every fix, as one with an alarm counts only where the fix before has none. */
const ALARM_FIXES_SQL = `
	SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t,
	       CASE WHEN attributes LIKE '%"alarm"%' THEN attributes::json->>'alarm' END AS alarm,
	       round((speed * 1.852)::numeric, 1)::float8 AS kmh,
	       lat, lon
	FROM ${storedSql(
		'id, fixtime, speed, attributes, lat, lon',
		'id, fixtime, speed, attributes, ST_Y(geom), ST_X(geom)'
	)} u
	ORDER BY fixtime, id DESC`;

/** The "alarm=" value notes of the window whose raw fix is gone (see NOTES_SQL). */
const ALARM_NOTES_SQL = `
	SELECT (extract(epoch FROM ${NOTE_T}) * 1000)::float8 AS t, n.value->>0 AS alarm
	FROM (
		SELECT fixtime, att_compressed FROM km_pruned
		WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3 AND fixtime <= $4
		UNION ALL
		(SELECT fixtime, att_compressed FROM km_pruned
		 WHERE server_id = $1 AND deviceid = $2 AND fixtime > $4 ORDER BY fixtime LIMIT 1)
	) p
	CROSS JOIN LATERAL jsonb_array_elements(p.att_compressed->'alarm=') AS n
	WHERE ${NOTE_T} >= $3 AND ${NOTE_T} <= $4
	  AND NOT EXISTS (SELECT 1 FROM km_positions r
	      WHERE r.server_id = $1 AND r.deviceid = $2 AND r.is_spike IS NOT TRUE
	        AND r.fixtime BETWEEN ${NOTE_T} - interval '0.5 s' AND ${NOTE_T} + interval '0.5 s')
	ORDER BY t`;

/** The alarms of one window (shared/driveAlarms.ts), earliest first. */
export async function queryDriveAlarms(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<DriveAlarm[]> {
	const at = [serverId, deviceId, from.toISOString(), to.toISOString()];
	const [fixes, notes] = await Promise.all([
		kmQueryLong<AlarmFix & Record<string, unknown>>(ALARM_FIXES_SQL, at),
		kmQueryLong<AlarmNote & Record<string, unknown>>(ALARM_NOTES_SQL, at)
	]);
	return driveAlarms(fixes.rows, notes.rows);
}

type SeriesRow = Record<string, unknown> & { others?: Record<string, number> | null };

/**
 * The series rows with each noted value as a point of its own, only that value
 * set and `note` 1; one at a row's very time fills what that row lacks.
 */
function withNotes(rows: SeriesRow[], notes: { t: number; key: string; v: number }[]): SeriesRow[] {
	if (!notes.length) return rows;
	const at = new Map(rows.map((row) => [Number(row.t), row]));
	/** The attribute each row's value of a point came from: the first listed one wins. */
	const rank = new Map<string, number>();
	for (const { t, key, v } of notes) {
		let point = at.get(t);
		if (!point) at.set(t, (point = { t, note: 1 }));
		const attr = FROM_ATTRS.find((r) => (r.attrs as readonly string[]).includes(key));
		if (key === 'speed') point.kmh ??= v;
		else if (key === 'altitude') point.height ??= v;
		else if (attr) {
			const n = (attr.attrs as readonly string[]).indexOf(key);
			const held = rank.get(`${t} ${attr.key}`);
			if ((point[attr.key] ?? null) !== null && (held === undefined || held <= n)) continue;
			point[attr.key] = v;
			rank.set(`${t} ${attr.key}`, n);
		} else (point.others ??= {})[key] ??= v;
	}
	return [...at.values()].sort((a, b) => Number(a.t) - Number(b.t));
}

/** The other numbers of a position: what the device sent that no row draws. */
const OTHERS = `json_each(attributes::json) AS e
	 WHERE json_typeof(e.value) = 'number' AND e.key <> ALL($5::text[])`;

/**
 * Every stored position of one window as columns: t (epoch ms), kmh, and each of
 * DRIVE_ROWS the rows carry (null where a row lacks it), one row per fix time.
 * The pruner keeps a point for its place, not for its values, so km_positions is
 * read; a km_pruned row stands in only where its raw row is gone, and its value
 * notes then add the extremes of the fixes it dropped. `others` names the numbers
 * no row draws; with `more` their columns come too. `alarms` as queryDriveAlarms.
 */
export async function queryDriveSeries(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	more = false
): Promise<DriveSeries> {
	const cols = FROM_ATTRS.map((r) => {
		const reads = r.attrs.map((a) => `a."${a}"`);
		const v = reads.length > 1 ? `COALESCE(${reads.join(', ')})` : reads[0];
		return `CASE ${v} WHEN 'true' THEN 1 WHEN 'false' THEN 0 ELSE (${v})::float8 END::float8 AS "${r.key}"`;
	}).join(', ');
	const fields = LISTED.map((a) => `"${a}" text`).join(', ');
	const at = [serverId, deviceId, from.toISOString(), to.toISOString()];
	const stored = storedSql('id, fixtime, speed, altitude, attributes');
	const [r, names, notes, alarms] = await Promise.all([
		kmQueryLong<Record<string, unknown>>(
			// json_to_record parses a row's text once; `->>` on a cast in a subquery parses it per read
			`SELECT (extract(epoch FROM fixtime) * 1000)::float8 AS t,
			        round((COALESCE(speed, 0) * 1.852)::numeric, 1)::float8 AS kmh,
			        altitude::float8 AS height, ${cols}
			        ${more ? `, (SELECT json_object_agg(e.key, e.value) FROM ${OTHERS}) AS others` : ''}
			 FROM (SELECT DISTINCT ON (fixtime) * FROM ${stored} u ORDER BY fixtime, id DESC) w
			 LEFT JOIN LATERAL json_to_record(attributes::json) AS a(${fields}) ON true
			 ORDER BY t`,
			more ? [...at, LISTED] : at
		),
		more
			? null
			: kmQueryLong<{ key: string }>(
					`SELECT DISTINCT e.key FROM ${stored} w CROSS JOIN LATERAL ${OTHERS}
					 ORDER BY 1 LIMIT ${MAX_OTHERS}`,
					[...at, LISTED]
				),
		kmQueryLong<{ t: number; key: string; v: number }>(NOTES_SQL, at),
		queryDriveAlarms(serverId, deviceId, from, to)
	]);
	const rows = withNotes(r.rows, notes.rows);
	const column = (read: (row: SeriesRow) => unknown) =>
		rows.map((row) => (read(row) ?? null) as number | null);
	const out: DriveSeries = { t: column((row) => Number(row.t)), kmh: column((row) => row.kmh) };
	for (const row of DRIVE_ROWS) {
		if (row.key === 'kmh') continue;
		let col = column((x) => x[row.key]);
		if (row.key === 'height') col = knownHeights(col);
		// a height of 0 on every row is a device that has none
		if (col.some((v) => v !== null && (row.key !== 'height' || v !== 0))) out[row.key] = col;
	}
	if (rows.some((row) => row.note)) out.note = column((row) => row.note);
	if (alarms.length) out.alarms = alarms;
	const found = rows.flatMap((row) => Object.keys(row.others ?? {}));
	out.others = [...new Set([...(names?.rows.map((n) => n.key) ?? []), ...found])]
		.sort()
		.slice(0, MAX_OTHERS);
	if (more)
		out.more = Object.fromEntries(
			out.others.map((name) => [name, column((row) => row.others?.[name])])
		);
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

/** Cells of one parent are probed together, over one box. */
const PROBE_RES = 8;
/** Statements the history is read in: a much driven route has some 200,000 rows. */
const HISTORY_PARTS = 4;

/**
 * The device's history inside the drive's cells: one index probe per parent of
 * them (km_pruned_geom_d5; d_log2 >= 5 is a literal so the partial index
 * matches), so that neighbouring cells read a row once. $4 and $5: which of the
 * parts this is. A cell's box is how fuposta builds cell geometry too
 * (ingestor.sql).
 */
const CORRIDOR_HISTORY_SQL = `
	WITH parent AS (
		SELECT array_agg(c::h3index) AS cells,
		       ST_SetSRID(ST_Extent(h3_cell_to_boundary(c::h3index)::geometry), 4326) AS box,
		       row_number() OVER (ORDER BY h3_cell_to_parent(c::h3index, ${PROBE_RES})) AS n
		FROM unnest($3::bigint[]) AS c
		GROUP BY h3_cell_to_parent(c::h3index, ${PROBE_RES})
	)
	SELECT (extract(epoch FROM h.fixtime) * 1000)::float8 AS t, h.cell::bigint::text AS c,
	       COALESCE(h.speed, 0)::float8 * 1.852 AS kmh, ST_X(h.geom) AS lon, ST_Y(h.geom) AS lat
	FROM parent
	CROSS JOIN LATERAL (
		SELECT p.fixtime, p.speed, p.geom,
		       h3_latlng_to_cell(p.geom::point, ${CMP_RES}) AS cell
		FROM km_pruned p
		WHERE p.server_id = $1 AND p.deviceid = $2 AND p.d_log2 >= 5 AND p.geom && parent.box
		-- Keeps the cell worked out once per row.
		OFFSET 0
	) h
	WHERE parent.n % $4::int = $5::int AND h.cell = ANY(parent.cells)`;

/** CORRIDOR_HISTORY_SQL in its parts, earliest first. */
async function corridorHistory(serverId: string, deviceId: number, cells: string[]) {
	const parts = await Promise.all(
		Array.from({ length: HISTORY_PARTS }, (_, i) =>
			kmQueryLong(CORRIDOR_HISTORY_SQL, [serverId, deviceId, cells, HISTORY_PARTS, i])
		)
	);
	return parts.flatMap((r) => r.rows);
}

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

	const history = (await corridorHistory(serverId, deviceId, seq))
		.map(toFix)
		.sort((a, b) => a.t - b.t);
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
