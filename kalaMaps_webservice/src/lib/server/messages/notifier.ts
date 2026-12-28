/**
 * The one evaluator of message rules, and their sender. It follows km_positions, where
 * the loader and the phone receiver both put every position, behind a cursor per device
 * that is stored in the same transaction as what was found. Two processes share the work
 * through row locks. Why it is here and not elsewhere: docs/design/messages.md.
 */
import type pg from 'pg';
import { logger } from '$lib/logger';
import { syncServerDevices } from '$lib/server/devices';
import { kmQuery, kmQueryLong, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { RHYTHM_MIN_DAYS, RULE_MAY_RUN } from '$lib/server/storage/messages';
import type { NamedPlace } from '$lib/utils/places';
import type { RuleKind, TargetKind } from '$lib/utils/messages';
import {
	newDeviceState,
	placeRules,
	QUIET_STOP_MS,
	quiet,
	silentFrom,
	step,
	type DeviceState,
	type Event,
	type Fix,
	type Rule,
	type RuleState
} from './detect';
import { message, outgoing } from './text';
import { send } from './send';

/**
 * Nothing older than this is sent: "arrived home" from the morning is history, not news,
 * and a phone that was off for a day, or a track loaded late, stays quiet.
 */
export const MAX_AGE_MS = 6 * 3600_000;
export const TICK_MS = 20_000;
const BATCH = 5000;
/** Traccar's lastUpdate is read this often while a rule watches one of its devices. */
const POLL_MS = 60_000;
/** After a start, phones have to get their held fixes in before quiet means anything. */
const GRACE_MS = QUIET_STOP_MS;
/** Waits after a failed attempt; the last one ends inside MAX_AGE_MS. */
export const RETRY_MIN = [1, 5, 15, 60, 240];
/** Events hold positions, so they are not kept: the newest of a rule excepted. */
const KEEP_DAYS = 30;
const LEASE_S = 120;

const startedAt = Date.now();
/** Per server_id: when its device list was last read. */
const polled = new Map<string, number>();

interface RuleRow {
	id: number;
	userId: number;
	serverId: string;
	deviceId: number;
	kind: RuleKind;
	placeId: number | null;
	hours: number | null;
	percent: number | null;
	source: string;
}

interface Device {
	serverId: string;
	deviceId: number;
	source: string;
	rules: RuleRow[];
}

/** Rules that may no longer run lose their state; those that may again start at now. */
async function arm(): Promise<void> {
	await kmQuery(
		`UPDATE km_msg_rules r SET armed_at = NULL, state = NULL
		  WHERE r.armed_at IS NOT NULL AND NOT (${RULE_MAY_RUN})`
	);
	await kmQuery(
		`UPDATE km_msg_rules r SET armed_at = now() WHERE r.armed_at IS NULL AND (${RULE_MAY_RUN})`
	);
}

async function watchedDevices(): Promise<Device[]> {
	const r = await kmQuery<RuleRow>(
		`SELECT r.id::int AS id, r.user_id::int AS "userId", r.server_id AS "serverId",
		        r.device_id::int AS "deviceId", r.kind, r.place_id::int AS "placeId", r.hours,
		        r.percent, d.source
		   FROM km_msg_rules r
		   JOIN km_devices d ON d.server_id = r.server_id AND d.device_id = r.device_id
		  WHERE r.armed_at IS NOT NULL`
	);
	const devices = new Map<string, Device>();
	for (const row of r.rows) {
		const key = `${row.serverId}:${row.deviceId}`;
		let d = devices.get(key);
		if (!d) devices.set(key, (d = { ...row, rules: [] }));
		d.rules.push(row);
	}
	return [...devices.values()];
}

/**
 * Traccar's newest report per device is what the loader fetches up to, and it is read
 * every ten minutes by default: too slow for a message.
 */
async function pollTraccar(devices: Device[]): Promise<void> {
	const due = [
		...new Set(devices.filter((d) => d.source === 'traccar').map((d) => d.serverId))
	].filter((s) => Date.now() - (polled.get(s) ?? 0) >= POLL_MS);
	if (!due.length) return;
	const r = await kmQuery<{ server_id: string; api_url: string; service_token: string }>(
		`SELECT server_id, api_url, service_token FROM km_connections
		  WHERE enabled AND api_url IS NOT NULL AND service_token IS NOT NULL
		    AND server_id = ANY($1)`,
		[due]
	);
	for (const c of r.rows) {
		try {
			await syncServerDevices(c.server_id, c.api_url, c.service_token);
			polled.set(c.server_id, Date.now());
		} catch (e) {
			logger.warn('messages: device poll failed', {
				server: c.server_id,
				message: e instanceof Error ? e.message : String(e)
			});
		}
	}
}

/**
 * Whether silence says something about the device: not while this server has just
 * started, the loader is away, or Traccar does not answer.
 */
async function pipelineUp(): Promise<(d: Device) => boolean> {
	const r = await kmQuery(
		`SELECT 1 FROM km_workers WHERE name = 'loader' AND last_seen > now() - interval '5 minutes'`
	);
	const up = !!r.rowCount && Date.now() - startedAt >= GRACE_MS;
	return (d) =>
		up && (d.source !== 'traccar' || Date.now() - (polled.get(d.serverId) ?? 0) < 5 * POLL_MS);
}

interface Row {
	id: string;
	t: number;
	lat: number;
	lon: number;
	speed_kmh: number | null;
	accuracy: number | null;
	attributes: string | null;
	is_spike: boolean | null;
	/** Unjudged although it has been stored for as long as a departure takes to prove itself. */
	held: boolean;
}

export function batteryOf(attributes: string | null): number | null {
	if (!attributes) return null;
	try {
		const v = (JSON.parse(attributes) as { batteryLevel?: unknown }).batteryLevel;
		return typeof v === 'number' && v >= 0 && v <= 100 ? v : null;
	} catch {
		return null;
	}
}

const toFix = (r: Row): Fix => ({
	t: Math.round(r.t),
	lat: r.lat,
	lon: r.lon,
	speedKmh: r.speed_kmh,
	// Trackers send 0 for "not measured".
	accuracy: r.accuracy !== null && r.accuracy > 0 ? r.accuracy : null,
	battery: batteryOf(r.attributes)
});

async function placesOf(client: pg.PoolClient, userIds: number[]) {
	const r = await client.query<NamedPlace & { userId: number }>(
		`SELECT id::int AS id, user_id::int AS "userId", name, icon, lat, lon, radius_m AS "radiusM"
		   FROM km_user_places WHERE user_id = ANY($1) ORDER BY name, id`,
		[userIds]
	);
	const by = new Map<number, NamedPlace[]>();
	for (const p of r.rows) {
		const list = by.get(p.userId);
		if (list) list.push(p);
		else by.set(p.userId, [p]);
	}
	return by;
}

async function record(
	client: pg.PoolClient,
	events: Event[],
	armed: Map<number, number>,
	now: number
): Promise<void> {
	for (const e of events) {
		// What happened before the rule was there is no news: this also keeps quiet
		// about everything a backfill or an import brings.
		if (e.at <= (armed.get(e.ruleId) ?? Infinity)) continue;
		await client.query(
			`INSERT INTO km_msg_events (rule_id, event_at, lat, lon, drive_from, drive_to, status)
			 VALUES ($1, to_timestamp($2::float8 / 1000), $3, $4, to_timestamp($5::float8 / 1000),
			         to_timestamp($6::float8 / 1000), $7)
			 ON CONFLICT (rule_id, event_at) DO NOTHING`,
			[
				e.ruleId,
				e.at,
				e.lat,
				e.lon,
				e.drive?.[0] ?? null,
				e.drive?.[1] ?? null,
				now - e.at > MAX_AGE_MS ? 'late' : 'pending'
			]
		);
	}
}

/**
 * Reads what one device has sent since the last time and applies its rules, in one
 * transaction. Returns true when there is more to read at once.
 */
export async function evaluateDevice(d: Device, up: boolean, now = Date.now()): Promise<boolean> {
	const key = [d.serverId, d.deviceId];
	const fresh = new Date(now - MAX_AGE_MS).toISOString();
	await kmQuery(
		`INSERT INTO km_msg_devices (server_id, device_id, cursor_t, state)
		 VALUES ($1, $2, $3::timestamptz AT TIME ZONE 'UTC', $4) ON CONFLICT DO NOTHING`,
		[...key, fresh, JSON.stringify(newDeviceState())]
	);
	return kmTransaction(async (client) => {
		const s = await client.query<{
			state: DeviceState;
			quiet_done: boolean;
			cursor_t: string;
			cursor_id: string;
		}>(
			`SELECT state, quiet_done, cursor_t::text, cursor_id FROM km_msg_devices
			  WHERE server_id = $1 AND device_id = $2 FOR UPDATE SKIP LOCKED`,
			key
		);
		if (!s.rowCount) return false; // another process has it
		let { state: dev, cursor_t: cursorT, cursor_id: cursorId } = s.rows[0];
		let quietDone = s.rows[0].quiet_done;

		const stored = await client.query<{ id: number; state: RuleState | null; armed: number }>(
			`SELECT id::int AS id, state, (extract(epoch FROM armed_at) * 1000)::float8 AS armed
			   FROM km_msg_rules WHERE id = ANY($1) AND armed_at IS NOT NULL ORDER BY id FOR UPDATE`,
			[d.rules.map((r) => r.id)]
		);
		const byId = new Map(stored.rows.map((r) => [r.id, r]));
		const places = await placesOf(client, [...new Set(d.rules.map((r) => r.userId))]);
		const rules: Rule[] = d.rules.flatMap((r) => {
			const row = byId.get(r.id);
			if (!row || r.kind === 'silent') return [];
			const own = places.get(r.userId) ?? [];
			const place = own.find((p) => p.id === r.placeId) ?? null;
			return [{ ...r, place, places: own, state: row.state }];
		});
		const armed = new Map(stored.rows.map((r) => [r.id, r.armed]));
		if (!rules.length) return false;
		// Nothing to carry over: the recent past only, to see where the device is.
		if (rules.every((r) => !r.state)) {
			dev = newDeviceState();
			cursorT = fresh;
			cursorId = '0';
			quietDone = false;
		}

		const found = await client.query<Row>(
			`SELECT id::text, (extract(epoch FROM fixtime) * 1000)::float8 AS t, lat, lon,
			        (speed * 1.852)::float8 AS speed_kmh, accuracy, attributes, is_spike,
			        is_spike IS NULL AND ingested_at <= to_timestamp($6::float8 / 1000) AS held
			   FROM km_positions
			  WHERE server_id = $1 AND deviceid = $2 AND (fixtime, id) > ($3::timestamp, $4::bigint)
			    AND fixtime <= $5::timestamp AND id > 0 AND NOT (lat = 0 AND lon = 0)
			  ORDER BY fixtime, id LIMIT ${BATCH}`,
			[...key, cursorT, cursorId, new Date(now + 5 * 60_000).toISOString(), now - QUIET_STOP_MS]
		);
		// Rows the despiker has judged: a jump that comes back must not read as having
		// left. It holds an excursion open until the device returns or has been seen away
		// for 15 minutes, so for a device that falls silent first it would never decide:
		// after that long in the database the row counts, by the despiker's own measure.
		// The first row still waiting ends the read, so that none is passed over.
		const open = found.rows.findIndex((r) => r.is_spike === null && !(up && r.held));
		const rows = open < 0 ? found.rows : found.rows.slice(0, open);

		const events: Event[] = [];
		if (rows.length) {
			placeRules(dev, rules);
			for (const row of rows) if (!row.is_spike) step(dev, rules, toFix(row), events);
			const end = rows[rows.length - 1];
			cursorT = new Date(Math.round(end.t)).toISOString();
			cursorId = end.id;
			quietDone = false;
		}
		const caughtUp = found.rows.length < BATCH && open < 0;
		if (caughtUp) {
			placeRules(dev, rules);
			if (up && !quietDone && dev.last && now - dev.last.t >= QUIET_STOP_MS) {
				quiet(dev, rules, now, events);
				quietDone = true;
			}
		}

		await record(client, events, armed, now);
		for (const r of rules)
			await client.query('UPDATE km_msg_rules SET state = $2 WHERE id = $1', [
				r.id,
				r.state && JSON.stringify(r.state)
			]);
		await client.query(
			`UPDATE km_msg_devices SET cursor_t = $3::timestamp, cursor_id = $4, state = $5,
			        quiet_done = $6
			  WHERE server_id = $1 AND device_id = $2`,
			[...key, cursorT, cursorId, JSON.stringify(dev), quietDone]
		);
		return found.rows.length === BATCH && open < 0;
	});
}

/**
 * The longest silence the device has by itself, per day worked out once: the fourth
 * longest gap of four weeks, so what happens about weekly is usual. null while there is
 * less than a week to judge by.
 */
export async function rhythm(d: Pick<Device, 'serverId' | 'deviceId'>): Promise<number | null> {
	const key = [d.serverId, d.deviceId];
	const held = await kmQuery<{ usual_s: number | null; fresh: boolean | null }>(
		`SELECT usual_s, usual_at > now() - interval '1 day' AS fresh FROM km_msg_devices
		  WHERE server_id = $1 AND device_id = $2`,
		key
	);
	if (held.rows[0]?.fresh) return held.rows[0].usual_s;
	let usual = held.rows[0]?.usual_s ?? null;
	try {
		// A busy device's four weeks take longer than the pool's ordinary limit allows.
		const r = await kmQueryLong<{ usual_s: number | null }>(
			`WITH g AS (
			   SELECT fixtime, extract(epoch FROM fixtime - lag(fixtime) OVER (ORDER BY fixtime)) AS gap
			     FROM km_positions
			    WHERE server_id = $1 AND deviceid = $2 AND is_spike IS NOT TRUE
			      AND fixtime > (now() AT TIME ZONE 'UTC') - interval '28 days'
			 )
			 SELECT CASE WHEN (SELECT min(fixtime) FROM g)
			                  <= (now() AT TIME ZONE 'UTC') - make_interval(days => $3)
			        THEN (SELECT gap::float8 FROM g WHERE gap IS NOT NULL ORDER BY gap DESC
			              OFFSET 3 LIMIT 1) END AS usual_s`,
			[...key, RHYTHM_MIN_DAYS]
		);
		usual = r.rows[0]?.usual_s ?? null;
	} catch (e) {
		// Noted below all the same: one try a day, and the last known rhythm stays.
		logger.warn('messages: rhythm read failed', {
			server: d.serverId,
			device: d.deviceId,
			message: e instanceof Error ? e.message : String(e)
		});
	}
	await kmQuery(
		`INSERT INTO km_msg_devices (server_id, device_id, cursor_t, state, usual_s, usual_at)
		 VALUES ($1, $2, now() AT TIME ZONE 'UTC', $3, $4, now())
		 ON CONFLICT (server_id, device_id) DO UPDATE SET usual_s = $4, usual_at = now()`,
		[...key, JSON.stringify(newDeviceState()), usual]
	);
	return usual;
}

/** A silence rule fires once per silence: the event carries the last report's time. */
async function checkSilence(d: Device, now = Date.now()): Promise<void> {
	const rules = d.rules.filter((r) => r.kind === 'silent' && r.hours !== null);
	if (!rules.length) return;
	const usual = await rhythm(d);
	const r = await kmQuery<{ t: number | null }>(
		`SELECT (extract(epoch FROM greatest(
		          (SELECT last_fixtime FROM km_devices WHERE server_id = $1 AND device_id = $2),
		          (SELECT max(fixtime) AT TIME ZONE 'UTC' FROM km_positions
		            WHERE server_id = $1 AND deviceid = $2
		              AND fixtime <= (now() AT TIME ZONE 'UTC') + interval '5 minutes'))) * 1000)::float8 AS t`,
		[d.serverId, d.deviceId]
	);
	const last = r.rows[0]?.t;
	if (last == null) return;
	for (const rule of rules) {
		const from = silentFrom(last, rule.hours!, usual);
		if (from === null || now < from) continue;
		await kmQuery(
			`INSERT INTO km_msg_events (rule_id, event_at, status)
			 SELECT id, to_timestamp($2::float8 / 1000), $4 FROM km_msg_rules
			  WHERE id = $1 AND armed_at < to_timestamp($3::float8 / 1000)
			 ON CONFLICT (rule_id, event_at) DO NOTHING`,
			[rule.id, Math.round(last), from, now - from > MAX_AGE_MS ? 'late' : 'pending']
		);
	}
}

export async function evaluate(): Promise<void> {
	await arm();
	const devices = await watchedDevices();
	if (!devices.length) return;
	await pollTraccar(devices);
	const up = await pipelineUp();
	// One probe per watched device finds those with something to do.
	const work = await kmQuery<{ n: number }>(
		`SELECT k.n::int AS n
		   FROM unnest($1::text[], $2::bigint[], $4::boolean[])
		        WITH ORDINALITY AS k(server_id, device_id, up, n)
		   LEFT JOIN km_msg_devices s USING (server_id, device_id)
		  WHERE s.server_id IS NULL
		     OR EXISTS (SELECT 1 FROM km_positions p
		                 WHERE p.server_id = k.server_id AND p.deviceid = k.device_id
		                   AND p.fixtime >= s.cursor_t AND (p.fixtime, p.id) > (s.cursor_t, s.cursor_id)
		                   AND p.id > 0)
		     OR (k.up AND NOT s.quiet_done AND (s.state->'last'->>'t')::float8 < $3)
		     OR EXISTS (SELECT 1 FROM km_msg_rules r
		                 WHERE r.server_id = k.server_id AND r.device_id = k.device_id
		                   AND r.armed_at IS NOT NULL AND r.state IS NULL AND r.kind <> 'silent')`,
		[
			devices.map((d) => d.serverId),
			devices.map((d) => d.deviceId),
			Date.now() - QUIET_STOP_MS,
			devices.map(up)
		]
	);
	const todo = new Set(work.rows.map((r) => r.n - 1));
	for (const [i, d] of devices.entries()) {
		try {
			if (todo.has(i)) while (await evaluateDevice(d, up(d))) await new Promise(setImmediate);
			if (up(d)) await checkSilence(d);
		} catch (e) {
			logger.warn('messages: evaluation failed', {
				server: d.serverId,
				device: d.deviceId,
				message: e instanceof Error ? e.message : String(e)
			});
		}
	}
}

interface Due {
	id: number;
	attempts: number;
	runs: boolean;
	kind: RuleKind;
	device: string;
	serverId: string;
	deviceId: number;
	at: number;
	tz: string;
	place: string | null;
	hours: number | null;
	percent: number | null;
	targetId: number;
	/** Past the age beyond which nothing is sent. */
	expired: boolean;
	lastError: string | null;
	withPlace: boolean;
	withLink: boolean;
	withCoords: boolean;
	origin: string | null;
	lat: number | null;
	lon: number | null;
	driveFrom: number | null;
	driveTo: number | null;
	targetKind: TargetKind;
	url: string;
	token: string | null;
}

/**
 * Sends one due event. The claim moves its next try ahead before anything leaves, so no
 * second process takes it; a process that dies while sending leaves it to be tried again,
 * with the same event id in the message. false when nothing is due.
 */
export async function deliverOne(): Promise<boolean> {
	const claimed = await kmQuery<{ id: string }>(
		`UPDATE km_msg_events SET attempts = attempts + 1,
		        next_try_at = now() + make_interval(secs => $1)
		  WHERE id = (SELECT id FROM km_msg_events WHERE status = 'pending' AND next_try_at <= now()
		               ORDER BY next_try_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
		 RETURNING id`,
		[LEASE_S]
	);
	if (!claimed.rowCount) return false;
	const ms = (c: string) => `(extract(epoch FROM ${c}) * 1000)::float8`;
	const r = await kmQuery<Due>(
		`SELECT e.id::int AS id, e.attempts, (${RULE_MAY_RUN}) AS runs, r.kind, d.name AS device,
		        r.server_id AS "serverId", r.device_id::int AS "deviceId", ${ms('e.event_at')} AS at,
		        r.tz, p.name AS place, r.target_id::int AS "targetId", e.last_error AS "lastError",
		        -- A silence's event carries the last report, which is old when it fires.
		        CASE WHEN r.kind = 'silent' THEN e.created_at ELSE e.event_at END
		          < now() - make_interval(secs => $2) AS expired,
		        r.hours, r.percent, r.with_place AS "withPlace",
		        r.with_link AS "withLink", r.with_coords AS "withCoords", r.origin, e.lat, e.lon,
		        ${ms('e.drive_from')} AS "driveFrom", ${ms('e.drive_to')} AS "driveTo",
		        t.kind AS "targetKind", t.url, t.token
		   FROM km_msg_events e
		   JOIN km_msg_rules r ON r.id = e.rule_id
		   JOIN km_msg_targets t ON t.id = r.target_id
		   LEFT JOIN km_devices d ON d.server_id = r.server_id AND d.device_id = r.device_id
		   LEFT JOIN km_user_places p ON p.id = r.place_id
		  WHERE e.id = $1`,
		[claimed.rows[0].id, MAX_AGE_MS / 1000]
	);
	const e = r.rows[0];
	if (!e) return true; // deleted with its rule
	if (!e.runs) {
		await kmQuery(`UPDATE km_msg_events SET status = 'cancelled' WHERE id = $1`, [e.id]);
		return true;
	}
	if (e.expired) {
		await kmQuery('UPDATE km_msg_events SET status = $2 WHERE id = $1', [
			e.id,
			e.lastError === null ? 'late' : 'failed'
		]);
		return true;
	}
	const m = message({
		...e,
		drive: e.driveFrom !== null && e.driveTo !== null ? [e.driveFrom, e.driveTo] : null
	});
	const answer = await send(outgoing({ kind: e.targetKind, url: e.url, token: e.token }, m));
	if (answer.ok) {
		await kmQuery(
			`UPDATE km_msg_events SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`,
			[e.id]
		);
		return true;
	}
	const wait = RETRY_MIN[e.attempts - 1];
	await kmQuery(
		`UPDATE km_msg_events SET status = $2, last_error = $3,
		        next_try_at = now() + make_interval(mins => $4)
		  WHERE id = $1`,
		[
			e.id,
			wait === undefined ? 'failed' : 'pending',
			// The answer's body stays with the administrator's test: it may name the address.
			answer.status === null ? 'no answer' : `HTTP ${answer.status}`,
			wait ?? 0
		]
	);
	if (answer.status === null) {
		// A dead target costs one timeout, not one for each event waiting on it, which
		// would hold up every other target. No attempt is counted for those.
		await kmQuery(
			`UPDATE km_msg_events e SET next_try_at =
			        greatest(e.next_try_at, now() + make_interval(mins => $3)), last_error = 'no answer'
			   FROM km_msg_rules r
			  WHERE r.id = e.rule_id AND r.target_id = $2 AND e.status = 'pending' AND e.id <> $1`,
			[e.id, e.targetId, wait ?? RETRY_MIN[0]]
		);
	}
	return true;
}

/** The newest event of a rule, and the newest sent one, are what the list reads. */
export async function dropOldEvents(): Promise<void> {
	await kmQuery(
		`DELETE FROM km_msg_events
		  WHERE event_at < now() - make_interval(days => $1) AND status <> 'pending'
		    AND id NOT IN (SELECT max(id) FROM km_msg_events GROUP BY rule_id)
		    AND id NOT IN (SELECT DISTINCT ON (rule_id) id FROM km_msg_events
		                    WHERE sent_at IS NOT NULL ORDER BY rule_id, sent_at DESC)`,
		[KEEP_DAYS]
	);
}

let started = false;

/** Start the evaluator and the sender once. Safe to call more than once. */
export function startNotifier(): void {
	if (started) return;
	started = true;
	const loop = (what: string, work: () => Promise<void>, everyMs: number) => {
		const turn = async () => {
			try {
				await work();
			} catch (e) {
				logger.warn(`messages: ${what} failed`, {
					message: e instanceof Error ? e.message : String(e)
				});
			}
			setTimeout(() => void turn(), everyMs);
		};
		setTimeout(() => void turn(), 5_000);
	};
	loop('evaluation', evaluate, TICK_MS);
	// Its own loop: a target that answers slowly must not hold back the evaluation.
	loop(
		'sending',
		async () => {
			while (await deliverOne());
		},
		5_000
	);
	loop('retention', dropOldEvents, 24 * 3600_000);
	logger.info('message rules started', { everyMs: TICK_MS });
}
