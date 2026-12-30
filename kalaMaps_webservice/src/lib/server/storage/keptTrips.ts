/**
 * A device's figures for a window, finished days kept (keptDays.ts): its
 * drives, and what its rows add to Pulse's days, series and speed bands. The
 * answer is that of one statement over the whole window.
 *
 * The window is cut only where a silence of TRIP_GAP_S starts a run: the first
 * one of each UTC day. No drive crosses such a cut, so each comes whole and once,
 * and a part is read from the one row before it, which is all the trip rule needs
 * of the past (the ignition as it was left), and all that a row needs to know the
 * day it counts on. A row before the window is not read. A long read goes in pieces of
 * PIECE_DAYS, each kept as it arrives, to stay under the statement limit. Only parts that end at a cut are kept, the rest is read every
 * time. Each use of a kept part checks the stamp of its rows, so an import, a
 * deletion or a late backlog shows at the next call.
 */
import { FINAL_AFTER_MS } from '../cache/historyChanges';
import { readKept, versionOf, writeKept, type KeptPart, type Kind } from './keptDays';
import { kmQueryLong } from './kalamapsDb';
import {
	FLEET_PARTS,
	MOVING_KMH,
	PULSE_FLEET_SQL,
	PULSE_JIT_ABOVE_COST,
	PULSE_SERIES_SQL,
	PULSE_SLOTS_SQL,
	PULSE_TRIPS_SQL,
	SERIES_BUCKET_S,
	SPEED_ACC_M,
	pulseTripOf,
	type PulseDay,
	type PulseFleetDay,
	type PulseTrip,
	type PulseTripRow
} from './pulse';
import { driveRules, type DriveRules } from '$lib/shared/trips';
import { SPEED_BANDS } from '$lib/utils/speedBands';

/** A drive without its day, which depends on the viewer's zone. */
export type TripRow = Omit<PulseTripRow, 'day'>;

/** What a part's rows add up to. */
interface Slots {
	/** Microseconds per speed band. */
	bands: number[];
	/** Per quarter hour, four numbers: its start, rows, microseconds moving, last fix. */
	quarters: number[];
}

/** What a part adds to the all-devices list. */
interface FleetPart {
	/** Per quarter hour, three numbers: its start, rows, last fix. */
	quarters: number[];
	/** Per drive, two numbers: its start, metres. */
	drives: number[];
}

const DAY_MS = 86_400_000;
const QUARTER_MS = 15 * 60_000;
/** The most days one statement reads, and how many such statements of a run go at once. */
export const PIECE_DAYS = 90;
const PIECES_AT_ONCE = 2;

/** A place to cut: a run's first row, and the row before it. */
interface Edge {
	/** The row's fixtime as the database wrote it, to the microsecond. */
	at: string;
	ms: number;
	prev: string | null;
	prevMs: number | null;
	/** Of the part that starts here: its row before, its row count and their times. */
	stamp?: string;
	/** The part that starts here is known to hold no row. */
	empty?: boolean;
	/** The database's time when the stamp was taken. */
	seen?: string;
}

/**
 * For each device in $2: the window start $5 and, for each day start in $3, the
 * first run that starts within that day and before $6. With each, the row before
 * it and the stamp of the rows up to the next one: how many, and the sum of their
 * times' hashes, so that one row in place of another shows. Of the last, open
 * part only whether it has a row before $6: most devices of a fleet have none,
 * and nothing is read for them. From the (server_id, deviceid, fixtime) index
 * alone.
 */
const PARTS_SQL = `
	WITH device AS (
		SELECT unnest($2::bigint[]) AS id
	), cut AS (
		SELECT device.id, c.fixtime AS at, p.fixtime AS prev
		FROM device
		CROSS JOIN unnest($3::timestamptz[]) AS b(d)
		CROSS JOIN LATERAL (
			SELECT fixtime FROM (
				SELECT fixtime, fixtime - lag(fixtime) OVER (ORDER BY fixtime) AS gap
				FROM km_pruned
				WHERE server_id = $1 AND deviceid = device.id
				  AND fixtime >= (b.d AT TIME ZONE 'UTC') - make_interval(secs => $4)
				  AND fixtime < (b.d AT TIME ZONE 'UTC') + interval '1 day'
				  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			) r
			WHERE fixtime >= b.d AT TIME ZONE 'UTC'
			  AND (gap IS NULL OR gap > make_interval(secs => $4))
			ORDER BY fixtime
			LIMIT 1
		) c
		LEFT JOIN LATERAL (
			SELECT fixtime FROM km_pruned
			WHERE server_id = $1 AND deviceid = device.id AND fixtime < c.fixtime
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			ORDER BY fixtime DESC
			LIMIT 1
		) p ON true
	), edge AS (
		SELECT id, $5::timestamptz AT TIME ZONE 'UTC' AS at, NULL::timestamp AS prev FROM device
		UNION ALL
		SELECT id, at, prev FROM cut WHERE at < $6::timestamptz AT TIME ZONE 'UTC'
	), part AS (
		SELECT id, at, prev, lead(at) OVER (PARTITION BY id ORDER BY at) AS next FROM edge
	)
	SELECT now()::text AS seen, part.id::text AS id, part.at::text AS at, (extract(epoch FROM part.at) * 1000)::float8 AS ms,
	       part.prev::text AS prev, (extract(epoch FROM part.prev) * 1000)::float8 AS prev_ms,
	       s.n, s.h,
	       CASE WHEN part.next IS NULL THEN NOT EXISTS (
	         SELECT FROM km_pruned
	         WHERE server_id = $1 AND deviceid = part.id AND fixtime >= part.at
	           AND fixtime < $6::timestamptz AT TIME ZONE 'UTC'
	       ) ELSE s.n = '0' END AS empty
	FROM part
	CROSS JOIN LATERAL (
		-- The last part has no next one, so nothing is counted for it.
		SELECT count(*)::text AS n, sum(timestamp_hash(fixtime))::text AS h
		FROM km_pruned
		WHERE server_id = $1 AND deviceid = part.id AND fixtime >= part.at AND fixtime < part.next
	) s
	ORDER BY part.id, part.at`;

/** Part i of a window, between two edges; the last one ends at no cut and is open. */
interface Part {
	a: Edge;
	b: Edge;
	deviceId: number;
	/** The window's first: its start is no cut. */
	head: boolean;
	closed: boolean;
	rules: DriveRules;
}

/** The parts of the window, per device, from one statement. */
async function partsOf(
	serverId: string,
	deviceIds: number[],
	from: Date,
	to: Date,
	rules: DriveRules = driveRules()
): Promise<Part[][]> {
	const start: Edge = { at: from.toISOString(), ms: from.getTime(), prev: null, prevMs: null };
	const end: Edge = { at: to.toISOString(), ms: to.getTime(), prev: null, prevMs: null };
	const last = Math.min(to.getTime(), Date.now() - FINAL_AFTER_MS);
	const days: string[] = [];
	for (let d = (Math.floor(from.getTime() / DAY_MS) + 1) * DAY_MS; d < last; d += DAY_MS)
		days.push(new Date(d).toISOString());
	const found = new Map<number, Edge[]>();
	if (days.length) {
		const r = await kmQueryLong<{
			id: string;
			at: string;
			ms: number;
			prev: string | null;
			prev_ms: number;
			n: string;
			h: string | null;
			empty: boolean;
			seen: string;
		}>(PARTS_SQL, [serverId, deviceIds, days, rules.tripGapS, start.at, to.toISOString()]);
		for (const c of r.rows) {
			const edges = found.get(Number(c.id));
			// A row before the window is none of its own: read from there, the first
			// row would count on that row's day.
			const inside = c.prev !== null && Number(c.prev_ms) >= from.getTime();
			const edge = {
				at: c.at,
				ms: Number(c.ms),
				prev: inside ? c.prev : null,
				prevMs: inside ? Number(c.prev_ms) : null,
				stamp: `${c.prev}|${c.n}|${c.h}`,
				empty: c.empty,
				seen: c.seen
			};
			// A device's first row is the window start: it keeps the caller's own bound.
			if (edges) edges.push(edge);
			else
				found.set(Number(c.id), [
					{ ...start, stamp: edge.stamp, empty: edge.empty, seen: edge.seen }
				]);
		}
	}
	return deviceIds.map((deviceId) => {
		const starts = found.get(deviceId) ?? [start];
		const edges = [...starts, end];
		return starts.map((a, i) => ({
			a,
			b: edges[i + 1],
			deviceId,
			head: i === 0,
			closed: i < starts.length - 1,
			rules
		}));
	});
}

/** The bounds of one statement that reads the neighbouring parts of `run`. */
const bounds = (run: Part[]) => [run[0].a.prev ?? run[0].a.at, run[run.length - 1].b.at] as const;

/** Neighbouring parts in pieces of at most PIECE_DAYS; a longer part is a piece of its own. */
function piecesOf(run: Part[]): Part[][] {
	const pieces: Part[][] = [];
	for (const part of run) {
		const piece = pieces[pieces.length - 1];
		if (piece && part.b.ms - piece[0].a.ms <= PIECE_DAYS * 86_400_000) piece.push(part);
		else pieces.push([part]);
	}
	return pieces;
}

/** Runs the tasks handed to it, `n` at a time, in the order they came. */
function atMost(n: number) {
	let free = n;
	const waiting: (() => void)[] = [];
	return async <T>(task: () => Promise<T>): Promise<T> => {
		if (free) free--;
		else await new Promise<void>((go) => waiting.push(go));
		try {
			return await task();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else free++;
		}
	};
}

const keptPart = ({ a, b, deviceId, head, rules }: Part): KeptPart => ({
	rules,
	deviceId,
	head,
	prev: a.prev,
	from: a.at,
	to: b.at,
	stamp: a.stamp!,
	seen: a.seen!
});

const keyOf = (kind: Kind, p: Part) => `${kind}|${p.deviceId}|${p.head}|${p.b.at}`;

/** What the store holds of the closed parts, by keyOf, for all kinds from one statement. */
async function storedOf(serverId: string, kinds: Kind[], parts: Part[]): Promise<Stored> {
	const wanted = kinds.flatMap((kind) =>
		parts.filter((p) => p.closed && !p.a.empty).map((p) => ({ kind, p }))
	);
	const values = await readKept(
		serverId,
		wanted.map(({ kind, p }) => ({ ...keptPart(p), kind }))
	);
	const stored: Stored = new Map();
	wanted.forEach(({ kind, p }, i) => {
		if (values[i] !== undefined) stored.set(keyOf(kind, p), values[i]);
	});
	return stored;
}

type Stored = Map<string, unknown>;

/** Closed parts being read, shared with who asks meanwhile. */
const loading = new Map<string, Promise<unknown>>();

/**
 * One value per part: stored ones from `stored`, neighbouring others in one call
 * of `load` per piece, so that a failed piece costs its own parts only; each
 * piece is stored as it arrives. `none` is the value of no rows.
 */
function held<T>(
	kind: Kind,
	serverId: string,
	parts: Part[],
	stored: Stored,
	load: (run: Part[]) => Promise<T[]>,
	none: () => T
): Promise<T>[] {
	const key = (p: Part) =>
		`${kind}|${serverId}|${p.deviceId}|${p.a.prev}|${p.a.at}|${p.b.at}|${p.a.stamp}|${versionOf(p.rules)}`;
	const out: Promise<T>[] = [];
	const slot = atMost(PIECES_AT_ONCE);
	let run: number[] = [];
	const flush = () => {
		if (!run.length) return;
		let i = run[0];
		for (const piece of piecesOf(run.map((at) => parts[at]))) {
			const got = piece.every((p) => p.a.empty)
				? Promise.resolve(piece.map(none))
				: slot(async () => {
						const values = await load(piece);
						await writeKept(
							serverId,
							kind,
							piece.flatMap((p, j) =>
								p.closed && !p.a.empty ? [{ ...keptPart(p), value: values[j] }] : []
							)
						);
						return values;
					});
			piece.forEach((p, j) => {
				const value = got.then((values) => values[j]);
				if (p.closed) {
					const k = key(p);
					loading.set(k, value);
					const done = () => loading.delete(k);
					value.then(done, done);
				} else value.catch(() => {});
				out[i++] = value;
			});
		}
		run = [];
	};
	parts.forEach((p, i) => {
		const have = p.closed ? (stored.get(keyOf(kind, p)) as T | undefined) : undefined;
		const shared = have === undefined && p.closed ? loading.get(key(p)) : undefined;
		if (have === undefined && !shared) return run.push(i);
		flush();
		out[i] = (shared as Promise<T> | undefined) ?? Promise.resolve(have as T);
	});
	flush();
	return out;
}

/** The drives of each part, earliest first. */
function tripsOf(serverId: string, parts: Part[], stored: Stored): Promise<TripRow[]>[] {
	return held(
		'd',
		serverId,
		parts,
		stored,
		async (run) => {
			const r = await kmQueryLong<PulseTripRow>(
				PULSE_TRIPS_SQL,
				[
					'UTC',
					serverId,
					[run[0].deviceId],
					...bounds(run),
					run[0].rules.tripGapS,
					run[0].rules.minTripM,
					SPEED_ACC_M,
					run[0].rules.stopS
				],
				{ jitAboveCost: PULSE_JIT_ABOVE_COST }
			);
			const rows = r.rows.map((row) => ({
				started_at: Number(row.started_at),
				ended_at: Number(row.ended_at),
				duration_s: Number(row.duration_s),
				distance_m: Number(row.distance_m),
				max_kmh: Number(row.max_kmh),
				start_lon: Number(row.start_lon),
				start_lat: Number(row.start_lat),
				end_lon: Number(row.end_lon),
				end_lat: Number(row.end_lat)
			}));
			return run.map(({ a, b }) => rows.filter((t) => t.started_at >= a.ms && t.started_at < b.ms));
		},
		() => []
	);
}

/** What each part's rows add up to. */
function slotsOf(serverId: string, parts: Part[], stored: Stored): Promise<Slots>[] {
	return held(
		's',
		serverId,
		parts,
		stored,
		async (run) => {
			const r = await kmQueryLong<Record<string, number | null>>(
				PULSE_SLOTS_SQL,
				[
					MOVING_KMH,
					serverId,
					[run[0].deviceId],
					...bounds(run),
					run[0].rules.tripGapS,
					run.map((p) => p.a.at)
				],
				{ jitAboveCost: PULSE_JIT_ABOVE_COST }
			);
			const out: Slots[] = run.map(() => ({ bands: SPEED_BANDS.map(() => 0), quarters: [] }));
			for (const row of r.rows) {
				const part = out[Number(row.part) - 1];
				// The bands hold all moving time between them.
				const us = SPEED_BANDS.map((_b, i) => Number(row[`band_${i}`] ?? 0));
				us.forEach((v, i) => (part.bands[i] += v));
				part.quarters.push(
					Number(row.t),
					Number(row.rows),
					us.reduce((a, v) => a + v, 0),
					Number(row.last_fix_ms)
				);
			}
			return out;
		},
		() => ({ bands: SPEED_BANDS.map(() => 0), quarters: [] })
	);
}

/** Each part's drive distance per point of the series: its start and metres, in turn. */
function seriesOf(serverId: string, parts: Part[], stored: Stored): Promise<number[]>[] {
	return held(
		'p',
		serverId,
		parts,
		stored,
		async (run) => {
			const r = await kmQueryLong<{ part: number; t: number; m: number }>(
				PULSE_SERIES_SQL,
				[
					'UTC',
					serverId,
					[run[0].deviceId],
					...bounds(run),
					run[0].rules.tripGapS,
					SERIES_BUCKET_S,
					run[0].rules.minTripM,
					run.map((p) => p.a.at),
					run[0].rules.stopS
				],
				{ jitAboveCost: PULSE_JIT_ABOVE_COST }
			);
			const out: number[][] = run.map(() => []);
			for (const row of r.rows) out[Number(row.part) - 1].push(Number(row.t), Number(row.m));
			return out;
		},
		() => []
	);
}

/** Reads that are running, by device and window. */
const reading = new Map<string, Promise<TripRow[]>>();

/** Drives in [from, to), earliest first; who asks while it is read shares the read. */
export function queryTripRows(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<TripRow[]> {
	const rules = driveRules();
	const key = `${serverId}|${deviceId}|${from.getTime()}|${to.getTime()}|${versionOf(rules)}`;
	let rows = reading.get(key);
	if (!rows) {
		rows = partsOf(serverId, [deviceId], from, to, rules)
			.then(async ([parts]) =>
				Promise.all(tripsOf(serverId, parts, await storedOf(serverId, ['d'], parts)))
			)
			.then((found) => found.flat())
			.finally(() => reading.delete(key));
		reading.set(key, rows);
	}
	return rows;
}

/**
 * For Review: the drives in [from, to), and the quarter hours (as Slots has
 * them) of its parts that touch [quartersFrom, quartersTo).
 */
export async function queryDrivesAndQuarters(
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	quartersFrom: number,
	quartersTo: number
): Promise<{ trips: TripRow[]; quarters: number[] }> {
	const [parts] = await partsOf(serverId, [deviceId], from, to);
	const stored = await storedOf(serverId, ['d', 's'], parts);
	const own = parts.filter((p) => p.b.ms > quartersFrom && p.a.ms < quartersTo);
	const [trips, slots] = await Promise.all([
		Promise.all(tripsOf(serverId, parts, stored)),
		Promise.all(slotsOf(serverId, own, stored))
	]);
	return { trips: trips.flat(), quarters: slots.flatMap((s) => s.quarters) };
}

/** The day an instant falls on in `timeZone`, YYYY-MM-DD. */
export function dayIn(timeZone: string): (t: number) => string {
	const format = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});
	return (t) => format.format(new Date(t));
}

const tripsIn = (day: (t: number) => string, rows: TripRow[]): PulseTrip[] =>
	rows.map((r) => pulseTripOf({ ...r, day: day(r.started_at) }));

/** A device's drives in a window, from the kept ones, each with its day in `tz`. */
export async function queryKeptTrips(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<PulseTrip[]> {
	return tripsIn(dayIn(timeZone), await queryTripRows(serverId, deviceId, from, to));
}

interface DayTotal {
	rows: number;
	movingUs: number;
	lastFixMs: number;
}

/** The totals of the day of `quarter`, begun when it is the first. */
function totalOf(
	totals: Map<string, DayTotal>,
	day: (t: number) => string,
	quarter: number
): DayTotal {
	const label = day(quarter);
	let total = totals.get(label);
	if (!total) totals.set(label, (total = { rows: 0, movingUs: 0, lastFixMs: 0 }));
	return total;
}

/** Each day's drives: a day's distance is that of the drives that start on it. */
function drivesByDay(
	day: (t: number) => string,
	drives: Iterable<readonly [number, number]>
): Map<string, { trips: number; m: number }> {
	const out = new Map<string, { trips: number; m: number }>();
	for (const [startedAt, m] of drives) {
		const label = day(startedAt);
		const d = out.get(label) ?? { trips: 0, m: 0 };
		out.set(label, { trips: d.trips + 1, m: d.m + m });
	}
	return out;
}

export interface KeptPulse {
	byDay: (PulseDay & { serverId: string; deviceId: number; lastFixMs: number | null })[];
	trips: PulseTrip[];
	/** [start of a SERIES_BUCKET_S slot, epoch ms; metres driven]. */
	series: [number, number][];
	speedBands: { label: string; seconds: number }[];
}

/** /api/pulse's figures for one device: days, drives, series and speed bands. */
export async function queryKeptPulse(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<KeptPulse> {
	const [parts] = await partsOf(serverId, [deviceId], from, to);
	const stored = await storedOf(serverId, ['d', 's', 'p'], parts);
	// Side by side: what is not kept takes as long as its slowest statement.
	const [drives, slots, points] = await Promise.all([
		Promise.all(tripsOf(serverId, parts, stored)).then((found) => found.flat()),
		Promise.all(slotsOf(serverId, parts, stored)),
		Promise.all(seriesOf(serverId, parts, stored))
	]);
	const day = dayIn(timeZone);
	const totals = new Map<string, DayTotal>();
	const series = new Map<number, number>();
	const bands = SPEED_BANDS.map(() => 0);
	for (const s of slots) {
		for (let i = 0; i < s.quarters.length; i += 4) {
			const total = totalOf(totals, day, s.quarters[i]);
			total.rows += s.quarters[i + 1];
			total.movingUs += s.quarters[i + 2];
			total.lastFixMs = Math.max(total.lastFixMs, s.quarters[i + 3]);
		}
		s.bands.forEach((us, i) => (bands[i] += us));
	}
	// A slot over a cut has a share in two parts.
	for (const p of points)
		for (let i = 0; i < p.length; i += 2) series.set(p[i], (series.get(p[i]) ?? 0) + p[i + 1]);
	const driven = drivesByDay(
		day,
		drives.map((t) => [t.started_at, t.distance_m] as const)
	);
	return {
		byDay: [...totals.keys()].sort().map((label) => {
			const total = totals.get(label)!;
			return {
				serverId,
				deviceId,
				day: label,
				distanceM: Math.round(driven.get(label)?.m ?? 0),
				movingS: Math.round(total.movingUs / 1e6),
				rows: total.rows,
				lastFixMs: total.lastFixMs,
				trips: driven.get(label)?.trips ?? 0
			};
		}),
		trips: tripsIn(day, drives),
		series: [...series.keys()].sort((a, b) => a - b).map((t) => [t, Math.round(series.get(t)!)]),
		speedBands: SPEED_BANDS.map((b, i) => ({
			label: b.label,
			seconds: Math.round(bands[i] / 1e6)
		}))
	};
}

/** What the all-devices list takes from each part of one device. */
function fleetPartsOf(serverId: string, parts: Part[], stored: Stored): Promise<FleetPart>[] {
	return held(
		'f',
		serverId,
		parts,
		stored,
		async (run) => {
			const r = await kmQueryLong<{
				part: number | null;
				t: number;
				rows: number;
				last_fix_ms: number;
				m: number | null;
			}>(
				PULSE_FLEET_SQL,
				[
					run.map((p) => p.a.at),
					serverId,
					[run[0].deviceId],
					...bounds(run),
					run[0].rules.tripGapS,
					run[0].rules.minTripM,
					run[0].rules.stopS
				],
				{ jitAboveCost: PULSE_JIT_ABOVE_COST }
			);
			const out: FleetPart[] = run.map(() => ({ quarters: [], drives: [] }));
			for (const row of r.rows) {
				const t = Number(row.t);
				if (row.part !== null)
					out[Number(row.part) - 1].quarters.push(t, Number(row.rows), Number(row.last_fix_ms));
				else {
					const i = run.findIndex(({ a, b }) => t >= a.ms && t < b.ms);
					if (i >= 0) out[i].drives.push(t, Number(row.m ?? 0));
				}
			}
			return out;
		},
		() => ({ quarters: [], drives: [] })
	);
}

/**
 * Per-device, per-day figures for every listed device, without moving time and
 * trip count. One statement cuts them all; then FLEET_PARTS devices are read at
 * a time, and each runner takes the next as it finishes one.
 */
export async function queryKeptFleet(
	timeZone: string,
	serverId: string,
	deviceIds: number[],
	from: Date,
	to: Date
): Promise<PulseFleetDay[]> {
	const parts = await partsOf(serverId, deviceIds, from, to);
	const stored = await storedOf(serverId, ['f'], parts.flat());
	const known = new Map<number, string>();
	const format = dayIn(timeZone);
	// Devices share their quarter hours, and naming a day is the dear part.
	const day = (t: number) => {
		const quarter = Math.floor(t / QUARTER_MS);
		let label = known.get(quarter);
		if (!label) known.set(quarter, (label = format(t)));
		return label;
	};
	const out: PulseFleetDay[][] = [];
	let taken = 0;
	const runner = async () => {
		while (taken < deviceIds.length) {
			const i = taken++;
			const found = await Promise.all(fleetPartsOf(serverId, parts[i], stored));
			const totals = new Map<string, DayTotal>();
			const drives: [number, number][] = [];
			for (const p of found) {
				for (let q = 0; q < p.quarters.length; q += 3) {
					const total = totalOf(totals, day, p.quarters[q]);
					total.rows += p.quarters[q + 1];
					total.lastFixMs = Math.max(total.lastFixMs, p.quarters[q + 2]);
				}
				for (let d = 0; d < p.drives.length; d += 2) drives.push([p.drives[d], p.drives[d + 1]]);
			}
			const driven = drivesByDay(day, drives);
			out[i] = [...totals.keys()].sort().map((label) => ({
				serverId,
				deviceId: deviceIds[i],
				day: label,
				distanceM: Math.round(driven.get(label)?.m ?? 0),
				rows: totals.get(label)!.rows,
				lastFixMs: totals.get(label)!.lastFixMs
			}));
		}
	};
	await Promise.all(Array.from({ length: FLEET_PARTS }, runner));
	return out.flat();
}
