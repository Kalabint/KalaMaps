/**
 * The drives of one device in a window, finished days kept (cache/closedHistory).
 * The answer is that of PULSE_TRIPS_SQL over the whole window.
 *
 * The window is cut only where a silence of TRIP_GAP_S starts a run: the first
 * one of each UTC day. No drive crosses such a cut, so each comes whole and once,
 * and a part is read from the one row before it, which is all the trip rule needs
 * of the past (the ignition as it was left). Only parts that end at a cut are
 * kept, the rest is read every time. Each use of a kept part checks the stamp of
 * its rows, so an import, a deletion or a late backlog shows at the next call.
 */
import { FINAL_AFTER_MS, historyChecked } from '../cache/historyChanges';
import { isKept, keep } from '../cache/closedHistory';
import { kmQueryLong } from './kalamapsDb';
import {
	PULSE_JIT_ABOVE_COST,
	PULSE_TRIPS_SQL,
	SPEED_ACC_M,
	TRIP_GAP_S,
	pulseTripOf,
	type PulseTrip,
	type PulseTripRow
} from './pulse';
import { MIN_TRIP_EXTENT_M } from '$lib/shared/trips';
import { deviceRefKey } from '$lib/deviceRef';

/** A drive without its day, which depends on the viewer's zone. */
export type TripRow = Omit<PulseTripRow, 'day'>;

const DAY_MS = 86_400_000;
/** Estimated memory of one kept drive. */
const TRIP_BYTES = 300;

/** A place to cut: a run's first row, and the row before it. */
interface Edge {
	/** The row's fixtime as the database wrote it, to the microsecond. */
	at: string;
	ms: number;
	prev: string | null;
	prevMs: number | null;
	/** Of the part that starts here: its row before, its row count and their times. */
	stamp?: string;
}

/**
 * The window start $5 and, for each day start in $3, the first run that starts
 * within that day and before $6. With each, the row before it and the stamp of
 * the rows up to the next one: how many, and the sum of their times' hashes, so
 * that one row in place of another shows. From the (server_id, deviceid,
 * fixtime) index alone.
 */
const PARTS_SQL = `
	WITH cut AS (
		SELECT c.fixtime AS at, p.fixtime AS prev
		FROM unnest($3::timestamptz[]) AS b(d)
		CROSS JOIN LATERAL (
			SELECT fixtime FROM (
				SELECT fixtime, fixtime - lag(fixtime) OVER (ORDER BY fixtime) AS gap
				FROM km_pruned
				WHERE server_id = $1 AND deviceid = $2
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
			WHERE server_id = $1 AND deviceid = $2 AND fixtime < c.fixtime
			  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			ORDER BY fixtime DESC
			LIMIT 1
		) p ON true
	), edge AS (
		SELECT $5::timestamptz AT TIME ZONE 'UTC' AS at, NULL::timestamp AS prev
		UNION ALL
		SELECT at, prev FROM cut WHERE at < $6::timestamptz AT TIME ZONE 'UTC'
	), part AS (
		SELECT at, prev, lead(at) OVER (ORDER BY at) AS next FROM edge
	)
	SELECT part.at::text AS at, (extract(epoch FROM part.at) * 1000)::float8 AS ms,
	       part.prev::text AS prev, (extract(epoch FROM part.prev) * 1000)::float8 AS prev_ms,
	       s.n, s.h
	FROM part
	CROSS JOIN LATERAL (
		-- The last part has no next one, so nothing is counted for it.
		SELECT count(*)::text AS n, sum(timestamp_hash(fixtime))::text AS h
		FROM km_pruned
		WHERE server_id = $1 AND deviceid = $2 AND fixtime >= part.at AND fixtime < part.next
	) s
	ORDER BY part.at`;

/** The edges of the window's parts: its start, then the cuts. */
async function edgesIn(serverId: string, deviceId: number, from: Date, to: Date): Promise<Edge[]> {
	const start: Edge = { at: from.toISOString(), ms: from.getTime(), prev: null, prevMs: null };
	const last = Math.min(to.getTime(), Date.now() - FINAL_AFTER_MS);
	const days: string[] = [];
	for (let d = (Math.floor(from.getTime() / DAY_MS) + 1) * DAY_MS; d < last; d += DAY_MS)
		days.push(new Date(d).toISOString());
	if (!days.length) return [start];
	const r = await kmQueryLong<{
		at: string;
		ms: number;
		prev: string | null;
		prev_ms: number;
		n: string;
		h: string | null;
	}>(PARTS_SQL, [serverId, deviceId, days, TRIP_GAP_S, start.at, to.toISOString()]);
	const [head, ...cuts] = r.rows.map((c) => ({
		at: c.at,
		ms: Number(c.ms),
		prev: c.prev,
		prevMs: c.prev === null ? null : Number(c.prev_ms),
		stamp: `${c.prev}|${c.n}|${c.h}`
	}));
	return [{ ...start, stamp: head?.stamp }, ...cuts];
}

/** The drives of the rows in [from, to), earliest first. */
async function statement(
	serverId: string,
	deviceId: number,
	from: string,
	to: string
): Promise<TripRow[]> {
	const r = await kmQueryLong<PulseTripRow>(
		PULSE_TRIPS_SQL,
		['UTC', serverId, [deviceId], from, to, TRIP_GAP_S, MIN_TRIP_EXTENT_M, SPEED_ACC_M],
		{ jitAboveCost: PULSE_JIT_ABOVE_COST }
	);
	return r.rows.map((row) => ({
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
}

async function read(serverId: string, deviceId: number, from: Date, to: Date): Promise<TripRow[]> {
	const device = deviceRefKey({ serverId, deviceId });
	const starts = await edgesIn(serverId, deviceId, from, to);
	const cuts = starts.length - 1;
	const end: Edge = { at: to.toISOString(), ms: to.getTime(), prev: null, prevMs: null };
	const edges = [...starts, end];
	// Part i lies between edges i and i + 1; the last one ends at no cut and is open.
	const parts = starts.map((a, i) => ({
		a,
		b: edges[i + 1],
		key: `d|${device}|${a.at}|${edges[i + 1].at}`,
		closed: i < cuts
	}));
	if (cuts) await historyChecked();

	// Neighbouring parts that are not held are read in one statement.
	const fresh: Promise<TripRow[]>[] = [];
	let run: number[] = [];
	const flush = () => {
		if (!run.length) return;
		const first = parts[run[0]].a;
		const rows = statement(serverId, deviceId, first.prev ?? first.at, parts[run.at(-1)!].b.at);
		for (const i of run) {
			const { a, b } = parts[i];
			fresh[i] = rows.then((all) => all.filter((t) => t.started_at >= a.ms && t.started_at < b.ms));
		}
		run = [];
	};
	parts.forEach((p, i) => (p.closed && isKept(p.key, p.a.stamp) ? flush() : run.push(i)));
	flush();

	const found = parts.map((p, i) =>
		p.closed
			? keep(
					p.key,
					device,
					p.a.prevMs ?? p.a.ms,
					p.b.ms,
					// Read alone if the kept value has gone since it was looked for.
					() => fresh[i] ?? statement(serverId, deviceId, p.a.prev ?? p.a.at, p.b.at),
					{ bytes: (rows) => rows.length * TRIP_BYTES, stamp: p.a.stamp }
				)
			: fresh[i]
	);
	return (await Promise.all(found)).flat();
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
	const key = `${serverId}|${deviceId}|${from.getTime()}|${to.getTime()}`;
	let rows = reading.get(key);
	if (!rows) {
		rows = read(serverId, deviceId, from, to).finally(() => reading.delete(key));
		reading.set(key, rows);
	}
	return rows;
}

/** queryPulseTrips' answer, from the kept drives. */
export async function queryKeptTrips(
	timeZone: string,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date
): Promise<PulseTrip[]> {
	const day = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});
	const rows = await queryTripRows(serverId, deviceId, from, to);
	return rows.map((r) => pulseTripOf({ ...r, day: day.format(new Date(r.started_at)) }));
}
