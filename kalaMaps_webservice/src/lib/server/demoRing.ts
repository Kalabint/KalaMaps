/**
 * The simulated vehicles drive in a ring: a loop repeats exactly, so the row of the fix that
 * becomes due is there already, one ring older. It is moved in time instead of a new one
 * added, in km_positions and in km_pruned, and every reader goes on reading ordinary rows.
 *
 * km_pruned is the archive of real installations: nothing but demoRing() says whose rows
 * may move.
 */
import type pg from 'pg';
import { DEMO_LOOP_MS, DEMO_PEOPLE, DEMO_TAXIS, demoDeviceId } from '$lib/shared/demo';

export interface Ring {
	ms: number;
	/** The clock the ring is counted on. */
	zone: 'UTC' | 'Europe/Zurich';
}

/** Six rounds of the loop; demo/demo_people.py lays one ring of history. */
export const TAXI_RING: Ring = { ms: 6 * DEMO_LOOP_MS, zone: 'UTC' };
/** The 26 weeks of the people's files, on the clock demo/demo_people.py lays them on. */
export const PEOPLE_RING: Ring = { ms: 182 * 86_400_000, zone: 'Europe/Zurich' };

/** A fix further ahead of the clock than this turns nothing: the whole ring would follow it. */
const AHEAD_MS = 5 * 60_000;

/**
 * The ring of a simulated device, null for every other: the web service's own taxis
 * (demo:<key>) and the demo stack's people and taxis (demo-<key>-<Monday>), pushed here.
 */
export function demoRing(uid: string, source: string): Ring | null {
	if (source !== 'osmand') return null;
	if (DEMO_TAXIS.some((t) => uid === demoDeviceId(t.key))) return TAXI_RING;
	const key = /^demo-([a-z0-9]+)-\d{8}$/.exec(uid)?.[1];
	if (DEMO_TAXIS.some((t) => t.key === key)) return TAXI_RING;
	return DEMO_PEOPLE.some((p) => p.key === key) ? PEOPLE_RING : null;
}

/** What moves along with a row, beside its id and time. */
const TABLES = [
	['km_positions', 'ingested_at = now()'],
	[
		'km_pruned',
		// the ids of the fixes a bead counts move with it
		'skipped_idsum = p.skipped_idsum + coalesce(p.skipped_points, 0) * (m.to_id - p.id)'
	]
] as const;

/** SQL: the naive UTC time `at` moved by `secs` on the clock of the zone. */
const moved = (at: string, secs: string, zone: string) =>
	`(((${at}) AT TIME ZONE 'UTC' AT TIME ZONE ${zone}) + make_interval(secs => ${secs}))
	 AT TIME ZONE ${zone} AT TIME ZONE 'UTC'`;

/**
 * Moves the rows `source` names (from_id, to_id, to_time) where their new id is free. $1 and
 * $2 are the server and the device.
 */
async function move(
	db: pg.PoolClient,
	[table, along]: (typeof TABLES)[number],
	source: string,
	params: unknown[]
): Promise<void> {
	await db.query(
		`WITH m AS (
		   SELECT DISTINCT ON (s.to_id) s.from_id, s.to_id, s.to_time FROM (${source}) s
		    WHERE NOT EXISTS (SELECT 1 FROM ${table} q
		           WHERE q.server_id = $1 AND q.deviceid = $2 AND q.id = s.to_id)
		    ORDER BY s.to_id, s.from_id DESC)
		 UPDATE ${table} p SET id = m.to_id, fixtime = m.to_time, ${along}
		   FROM m WHERE p.server_id = $1 AND p.deviceid = $2 AND p.id = m.from_id`,
		params
	);
}

/** The rows with a time after `after` and up to `upto`, moved by `secs`. */
async function shift(
	db: pg.PoolClient,
	device: unknown[],
	ring: Ring,
	{ after, upto, secs }: { after: string; upto: string; secs: number }
): Promise<void> {
	for (const t of TABLES)
		await move(
			db,
			t,
			`SELECT r.id AS from_id, r.to_time,
			        r.id + round(extract(epoch FROM r.to_time - r.fixtime) * 1000)::bigint AS to_id
			   FROM (SELECT id, fixtime, ${moved('fixtime', '$3', '$4')} AS to_time FROM ${t[0]}
			          WHERE server_id = $1 AND deviceid = $2
			            AND fixtime > $5::timestamp AND fixtime <= $6::timestamp) r`,
			[...device, secs, ring.zone, after, upto]
		);
}

/**
 * Before fixes of a simulated device are inserted: makes its rows one ring older than them
 * theirs, so that the insert adds only what had none. Where the vehicle stood still, the
 * rows of the times it left out are moved too: the whole ring by whole rings, then the
 * stretch up to the first fix, which the sender may not send (demoTaxi.ts goes a day back).
 */
export async function turnRing(
	db: pg.PoolClient,
	sid: string,
	device: { device_id: string; source: string },
	uid: string,
	fixes: { ms: number }[],
	now: number
): Promise<void> {
	const ring = demoRing(uid, device.source);
	if (!ring) return;
	const due = fixes.map((f) => f.ms).filter((ms) => ms <= now + AHEAD_MS);
	if (!due.length) return;
	const key = [sid, device.device_id];
	const secs = ring.ms / 1000;
	const first = new Date(due.reduce((a, b) => Math.min(a, b))).toISOString().slice(0, -1);

	// the newest row before the first fix, and how many whole rings it is behind
	const r = await db.query<{
		turns: number;
		newest: string;
		tail: string;
		head: string;
		from: string;
		until: string;
	}>(
		`SELECT n.turns, n.newest::text AS newest,
		        (${moved('n.newest', '-$4::float8', '$5')})::text AS tail,
		        (${moved('n.newest', 'n.turns * $4::float8', '$5')})::text AS head,
		        (${moved('n.newest', '(n.turns - 1) * $4::float8', '$5')})::text AS from,
		        (${moved('$3::timestamp', '-$4::float8', '$5')} - interval '1 microsecond')::text AS until
		   FROM (SELECT t.newest, floor(extract(epoch FROM
		                  ($3::timestamp AT TIME ZONE 'UTC' AT TIME ZONE $5)
		                  - (t.newest AT TIME ZONE 'UTC' AT TIME ZONE $5)) / $4::float8)::int AS turns
		           FROM (SELECT GREATEST(
		                   (SELECT max(fixtime) FROM km_positions
		                     WHERE server_id = $1 AND deviceid = $2 AND fixtime < $3::timestamp),
		                   (SELECT max(fixtime) FROM km_pruned
		                     WHERE server_id = $1 AND deviceid = $2 AND fixtime < $3::timestamp)
		                 ) AS newest) t
		          WHERE t.newest IS NOT NULL) n`,
		[...key, first, secs, ring.zone]
	);
	const at = r.rows[0];
	if (at) {
		if (at.turns > 0)
			await shift(db, key, ring, { after: at.tail, upto: at.newest, secs: at.turns * secs });
		if (at.from < at.until) await shift(db, key, ring, { after: at.from, upto: at.until, secs });
	}

	const times = due.map((ms) => new Date(ms).toISOString().slice(0, -1));
	for (const t of TABLES)
		await move(
			db,
			t,
			`SELECT w.id + round(extract(epoch FROM w.was - w.at) * 1000)::bigint AS from_id,
			        w.id AS to_id, w.at AS to_time
			   FROM (SELECT f.id, f.at, ${moved('f.at', '-$5::float8', '$6')} AS was
			           FROM unnest($3::bigint[], $4::timestamp[]) AS f(id, at)) w`,
			[...key, due.map(String), times, secs, ring.zone]
		);
}
