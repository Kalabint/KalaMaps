import type pg from 'pg';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';
import { kmTransaction } from '$lib/server/storage/kalamapsDb';
import { getEffectiveSetting } from '$lib/server/settings';
import { coverageWindowDays } from '$lib/server/devices';
import { publishListChange, publishPush, type PushEvent } from '$lib/shared/pushBus';
import { writeDeviceFields } from '$lib/server/deviceDetails';
import { turnRing } from '$lib/server/demoRing';

/**
 * OsmAnd-protocol ingest: phones and trackers send fixes straight into km_positions.
 * Protocol parity with Traccar's OsmAnd decoder (query/form and the Transistorsoft JSON
 * body). Values are stored verbatim like the loader does: speed in KNOTS, fixtime naive
 * UTC, attributes as JSON text with Traccar's names.
 */

const MS_TO_KNOTS = 1.943844;
const SECONDS_LIMIT = 2147483647; // Traccar: numeric timestamps below this are seconds, above ms
const MAX_UNIQUE_ID = 128;
/** Python datetime range, year 0001..9999, as epoch ms */
const MS_MIN = -62135596800000;
const MS_MAX = 253402300799999;

/** Concurrent ingest transactions; the rest wait (bounded) so a flood cannot drain the shared pool. */
const MAX_CONCURRENT = 8;
const SLOT_WAIT_MS = 10_000;

/** Query keys that map to columns or named attributes; every other key becomes an attribute. */
const RESERVED = new Set([
	'id',
	'deviceid',
	'timestamp',
	'lat',
	'lon',
	'location',
	'speed',
	'bearing',
	'heading',
	'altitude',
	'accuracy',
	'hdop',
	'batt',
	'charge',
	'driverUniqueId',
	'valid'
]);

/** Malformed request payload: the client gets 400, nothing is stored. */
export class ParseError extends Error {}
/** DB unavailable or failed: the client gets 503 and retries. */
export class StoreError extends Error {}

export type Attrs = Record<string, unknown>;

export interface Fix {
	/** epoch milliseconds: the position id and (as naive UTC) the fixtime */
	ms: number;
	lat: number | null;
	lon: number | null;
	/** knots */
	speed: number | null;
	course: number | null;
	altitude: number | null;
	accuracy: number | null;
	attributes: Attrs;
}

export type IngestResult = 'ok' | 'unknown' | 'disabled';

// ── pure parsing ───────────────────────────────────────────────────────────────

/** Attribute bag without a prototype, so a client key like "__proto__" is plain data. */
function newAttrs(): Attrs {
	return Object.create(null) as Attrs;
}

function newFix(ms: number): Fix {
	return {
		ms,
		lat: null,
		lon: null,
		speed: null,
		course: null,
		altitude: null,
		accuracy: null,
		attributes: newAttrs()
	};
}

function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Python's round(): half to even. */
function roundHalfEven(x: number): number {
	const r = Math.round(x);
	return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

const FLOAT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Decimal text -> number, or null when it is not a decimal float ("inf"/"nan" included). */
function floatOf(s: string): number | null {
	const t = s.trim();
	return FLOAT_RE.test(t) ? Number(t) : null;
}

/** Date fields -> epoch ms, or null when a field is out of range (month 13, Feb 30, ...). */
function utcMs(y: number, mo: number, d: number, h: number, mi: number, s: number): number | null {
	if (y < 1) return null;
	const dt = new Date(0);
	dt.setUTCFullYear(y, mo - 1, d);
	dt.setUTCHours(h, mi, s, 0);
	if (
		dt.getUTCFullYear() !== y ||
		dt.getUTCMonth() !== mo - 1 ||
		dt.getUTCDate() !== d ||
		dt.getUTCHours() !== h ||
		dt.getUTCMinutes() !== mi ||
		dt.getUTCSeconds() !== s
	)
		return null;
	return dt.getTime();
}

const ISO_RE =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;
const PLAIN_RE = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{1,2}):(\d{1,2})$/;

function badTimestamp(s: string): ParseError {
	return new ParseError(`bad timestamp ${JSON.stringify(s.slice(0, 40))}`);
}

/**
 * Traccar's timestamp rules -> epoch ms. Missing = now. Numeric below 2147483647 =
 * seconds, above = milliseconds. Text containing 'T' = ISO 8601 (Z/offset; naive = UTC).
 * Otherwise 'yyyy-MM-dd HH:mm:ss', ASSUMED UTC (Traccar parses it in the server's default
 * zone; trackers using this form send UTC). Result must fit year 1..9999.
 */
export function parseTimestamp(value: unknown, now: number = Date.now()): number {
	if (value === null || value === undefined || (typeof value === 'string' && !value.trim()))
		return now;
	if (typeof value === 'boolean') throw new ParseError('bad timestamp');
	let ms: number;
	const num = typeof value === 'number' ? value : typeof value === 'string' ? floatOf(value) : null;
	if (typeof value === 'number' && !Number.isFinite(value)) throw new ParseError('bad timestamp');
	if (num !== null) {
		if (!Number.isFinite(num)) throw new ParseError('bad timestamp');
		ms = roundHalfEven(Math.abs(num) < SECONDS_LIMIT ? num * 1000 : num);
	} else if (typeof value === 'string') {
		const s = value.trim();
		let m: RegExpExecArray | null;
		let v: number | null;
		if (s.includes('T')) {
			m = ISO_RE.exec(s);
			if (!m) throw badTimestamp(s);
			v = utcMs(+m[1], +m[2], +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
			if (v === null) throw badTimestamp(s);
			if (m[7]) v += roundHalfEven(+m[7].slice(0, 6).padEnd(6, '0') / 1000);
			if (m[8] && m[8] !== 'Z') {
				const sign = m[8][0] === '-' ? -1 : 1;
				const digits = m[8].slice(1).replace(':', '');
				const oh = +digits.slice(0, 2);
				const om = digits.length > 2 ? +digits.slice(2, 4) : 0;
				if (oh > 23 || om > 59) throw badTimestamp(s);
				v -= sign * (oh * 60 + om) * 60000;
			}
		} else {
			m = PLAIN_RE.exec(s);
			if (!m) throw badTimestamp(s);
			v = utcMs(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
			if (v === null) throw badTimestamp(s);
		}
		ms = v;
	} else {
		throw new ParseError('bad timestamp');
	}
	if (!Number.isFinite(ms) || ms < MS_MIN || ms > MS_MAX)
		throw new ParseError('timestamp out of range');
	return ms;
}

function num(name: string, v: unknown): number {
	let x: number | null;
	if (typeof v === 'number') x = v;
	else if (typeof v === 'boolean') x = v ? 1 : 0;
	else if (typeof v === 'string') x = floatOf(v);
	else x = null;
	if (x === null || !Number.isFinite(x)) throw new ParseError(`bad ${name}`);
	return x;
}

function opt(name: string, v: unknown): number | null {
	return v === null || v === undefined || (typeof v === 'string' && !v.trim())
		? null
		: num(name, v);
}

function checkCoords(lat: number | null, lon: number | null): void {
	if (lat === null || lon === null) return;
	if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180))
		throw new ParseError('coordinates out of range');
}

/** JSON flag -> boolean, or null (skip the attribute) when it is not a recognisable flag. */
export function asBool(v: unknown): boolean | null {
	if (typeof v === 'boolean') return v;
	if (typeof v === 'number') return v !== 0;
	if (typeof v === 'string') {
		const low = v.trim().toLowerCase();
		if (low === 'true' || low === '1') return true;
		if (low === 'false' || low === '0') return false;
	}
	return null;
}

export function checkUid(uid: string): void {
	if ([...uid].length > MAX_UNIQUE_ID) throw new ParseError('device id too long');
	if (/\p{Cc}/u.test(uid)) throw new ParseError('control character in device id');
}

/** Query attribute value -> number / boolean / string, like Traccar's generic attribute path. */
export function typed(v: string): number | boolean | string {
	const low = v.trim().toLowerCase();
	if (low === 'true' || low === 'false') return low === 'true';
	const x = floatOf(v);
	return x !== null && Number.isFinite(x) ? x : v;
}

/** Query / form parameters (first value per key) -> [unique_id, [Fix]]. Always exactly one fix. */
export function parseQuery(
	params: URLSearchParams | Record<string, string>,
	now?: number
): [string, Fix[]] {
	const p = new Map<string, string>();
	const entries = params instanceof URLSearchParams ? params.entries() : Object.entries(params);
	for (const [k, v] of entries) if (!p.has(k)) p.set(k, v);
	const first = (...keys: string[]): string | undefined => {
		for (const k of keys) {
			const v = p.get(k);
			if (v !== undefined) return v;
		}
		return undefined;
	};
	const uid = (first('id', 'deviceid') ?? '').trim();
	if (!uid) throw new ParseError('missing device id');
	checkUid(uid);
	const fix = newFix(parseTimestamp(p.get('timestamp'), now));
	let lat = opt('lat', p.get('lat'));
	let lon = opt('lon', p.get('lon'));
	const loc = p.get('location');
	if ((lat === null || lon === null) && loc) {
		const parts = loc.split(',');
		if (parts.length !== 2) throw new ParseError('bad location');
		lat = num('location', parts[0]);
		lon = num('location', parts[1]);
	}
	checkCoords(lat, lon);
	fix.lat = lat;
	fix.lon = lon;
	fix.speed = opt('speed', p.get('speed')); // knots, verbatim
	fix.course = opt('bearing', first('bearing', 'heading'));
	fix.altitude = opt('altitude', p.get('altitude'));
	fix.accuracy = opt('accuracy', p.get('accuracy'));
	const a = fix.attributes;
	const hdop = opt('hdop', p.get('hdop'));
	if (hdop !== null) a.hdop = hdop;
	const batt = opt('batt', p.get('batt'));
	if (batt !== null) a.batteryLevel = batt;
	const charge = p.get('charge');
	if (charge !== undefined) a.charge = ['true', '1'].includes(charge.trim().toLowerCase());
	const driver = p.get('driverUniqueId');
	if (driver) a.driverUniqueId = driver;
	for (const [k, v] of p) if (!RESERVED.has(k) && k) a[k] = typed(v);
	return [uid, [fix]];
}

function parseLocation(loc: unknown, root: Record<string, unknown>, now?: number): Fix {
	if (!isObj(loc)) throw new ParseError('location is not an object');
	const fix = newFix(parseTimestamp(loc.timestamp, now));
	const rawCoords = loc.coords;
	if (rawCoords !== null && rawCoords !== undefined && !isObj(rawCoords))
		throw new ParseError('coords is not an object');
	const coords: Record<string, unknown> = isObj(rawCoords) ? rawCoords : {};
	const lat = opt('latitude', coords.latitude);
	const lon = opt('longitude', coords.longitude);
	checkCoords(lat, lon);
	fix.lat = lat;
	fix.lon = lon;
	fix.altitude = opt('altitude', coords.altitude);
	fix.accuracy = opt('accuracy', coords.accuracy);
	const sp = opt('speed', coords.speed); // m/s on the wire
	fix.speed = sp !== null && sp >= 0 ? sp * MS_TO_KNOTS : null;
	if (fix.speed !== null && !Number.isFinite(fix.speed)) throw new ParseError('bad speed');
	const hd = opt('heading', coords.heading);
	fix.course = hd !== null && hd >= 0 ? hd : null;

	// Transistorsoft puts these in the location; accept the root too
	const look = (key: string): unknown => {
		const v = loc[key];
		return v === null || v === undefined ? root[key] : v;
	};
	const get = (d: unknown, key: string): unknown => (isObj(d) ? d[key] : undefined);
	const present = (v: unknown): boolean => v !== null && v !== undefined;

	const a = fix.attributes;
	const event = look('event');
	if (present(event)) a.event = event;
	const moving = look('is_moving');
	if (present(moving)) {
		const b = asBool(moving);
		if (b !== null) a.motion = b;
	}
	const odometer = look('odometer');
	if (present(odometer)) a.odometer = Math.trunc(num('odometer', odometer));
	const mock = look('mock');
	if (present(mock)) {
		const b = asBool(mock);
		if (b !== null) a.mock = b;
	}
	const activity = get(look('activity'), 'type');
	if (present(activity)) a.activity = activity;
	const bat = look('battery');
	const level = opt('battery.level', get(bat, 'level'));
	if (level !== null && level >= 0) a.batteryLevel = level * 100;
	const charging = get(bat, 'is_charging');
	if (present(charging)) {
		const b = asBool(charging);
		if (b !== null) a.charge = b;
	}
	const alarm = look('alarm');
	if (present(alarm)) a.alarm = alarm;
	const extras = look('extras');
	if (isObj(extras)) for (const [k, v] of Object.entries(extras)) a[k] = v;
	return fix;
}

/** Transistorsoft-style JSON body -> [unique_id, [Fix]]; `location` may be one object or a batch list. */
export function parseJson(obj: unknown, now?: number): [string, Fix[]] {
	if (!isObj(obj)) throw new ParseError('body is not an object');
	const raw = obj.device_id;
	const uid =
		raw !== null && raw !== undefined && typeof raw !== 'object' ? String(raw).trim() : '';
	if (!uid) throw new ParseError('missing device_id');
	checkUid(uid);
	const loc = obj.location;
	if (loc === null || loc === undefined) throw new ParseError('missing location');
	const locs = Array.isArray(loc) ? loc : [loc];
	return [uid, locs.map((x) => parseLocation(x, obj, now))];
}

/** Epoch ms -> naive UTC 'YYYY-MM-DD HH:MM:SS.mmm' (never a Date: node-pg would use the local zone). */
export function naiveUtc(ms: number): string {
	const d = new Date(ms);
	const p = (n: number, w = 2) => String(n).padStart(w, '0');
	return (
		`${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
		`${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}`
	);
}

/** False for no-coordinates and the (0,0) no-fix sentinel (same rule as the loader). */
export function storable(f: Fix): boolean {
	return f.lat !== null && f.lon !== null && !(f.lat === 0 && f.lon === 0);
}

// ── storage ────────────────────────────────────────────────────────────────────

export function serverId(): string {
	return env.OSMAND_SERVER_ID || 'osmand';
}
/**
 * The admin's switch (km_settings osmand.auto_register, default off). Not cached: it is
 * read on every refused result (unknown and disabled alike, so both cost the same), which
 * the per-address limiter has already counted; accepted fixes never read it.
 */
export async function autoRegister(): Promise<boolean> {
	return (await getEffectiveSetting('osmand.auto_register')) === true;
}
function maxPending(): number {
	const n = parseInt(env.OSMAND_MAX_PENDING ?? '', 10);
	return Number.isFinite(n) ? n : 20;
}

let active = 0;
const waiters: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
	if (active < MAX_CONCURRENT) {
		active++;
		return;
	}
	await new Promise<void>((resolve, reject) => {
		const t = setTimeout(() => {
			waiters.splice(waiters.indexOf(go), 1);
			reject(new StoreError('ingest queue full'));
		}, SLOT_WAIT_MS);
		const go = () => {
			clearTimeout(t);
			resolve();
		};
		waiters.push(go);
	});
}

function releaseSlot(): void {
	const next = waiters.shift();
	if (next)
		next(); // the slot passes straight to the waiter
	else active--;
}

type Db = pg.PoolClient;

async function lookup(db: Db, sid: string, uid: string) {
	const r = await db.query(
		`SELECT device_id, disabled, source FROM km_devices WHERE server_id = $1 AND unique_id = $2
		 ORDER BY device_id LIMIT 1`,
		[sid, uid]
	);
	return r.rows[0] as { device_id: string; disabled: boolean; source: string } | undefined;
}

export const registerLock = (db: Db, sid: string) =>
	db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['osmand_register:' + sid]);

/**
 * Insert the device under registerLock. device_id = GREATEST(max+1, nextval(seq)): the
 * sequence only moves up (dismissPhone raises it too), so a dismissed id is not reused,
 * and an install whose ids predate it continues above its current max.
 * coverageDays null = no coverage window. The source is 'osmand' for a phone, 'import' for
 * tracks from files (trackImport.ts).
 */
export async function insertDevice(
	db: Db,
	sid: string,
	uid: string,
	name: string,
	disabled: boolean,
	coverageDays: number | null = null,
	source: 'osmand' | 'import' = 'osmand'
): Promise<number> {
	const r = await db.query(
		`INSERT INTO km_devices (server_id, device_id, name, unique_id, disabled, source, h3_enabled, coverage_window)
		 SELECT $1::text, GREATEST(COALESCE(max(device_id), 0) + 1, nextval('km_osmand_device_seq')),
		        $2::text, $3::text, $4::boolean, '${source}', false, make_interval(days => $5::int)
		 FROM km_devices WHERE server_id = $1::text
		 RETURNING device_id`,
		[sid, name, uid, disabled, coverageDays]
	);
	return Number(r.rows[0].device_id);
}

/**
 * Insert uid as a disabled device with no pipeline opted in (like a new Traccar device)
 * unless the pending cap is reached. Serialised per server_id so ids stay unique.
 * A uid the admin DELETED (a marker in km_deleted_devices) is never auto-registered:
 * the phone stays refused as unknown until an admin lifts the marker or adds the
 * identifier back by hand (createPhone is a deliberate act and is not blocked).
 */
async function register(db: Db, sid: string, uid: string): Promise<boolean> {
	await registerLock(db, sid);
	if (await lookup(db, sid, uid)) return false;
	const marked = await db.query(
		'SELECT 1 FROM km_deleted_devices WHERE server_id = $1 AND unique_id = $2 LIMIT 1',
		[sid, uid]
	);
	if (marked.rowCount) return false;
	const c = await db.query(
		'SELECT count(*)::int AS n FROM km_devices WHERE server_id = $1 AND disabled',
		[sid]
	);
	if ((c.rows[0].n as number) >= maxPending()) return false;
	await insertDevice(db, sid, uid, uid, true);
	return true;
}

/**
 * Admin adds a phone: the device row for uid, greenlit (enabled, default coverage window;
 * h3 stays opt-in). Same lock as register(), so concurrent adds and auto-registrations
 * never share a device_id. Returns null when uid already exists on the server (pending or not).
 */
export async function createPhone(name: string, uid: string): Promise<{ deviceId: number } | null> {
	const sid = serverId();
	const days = await coverageWindowDays(); // before the lock: one pool client while it is held
	const deviceId = await kmTransaction(async (db) => {
		await registerLock(db, sid);
		if (await lookup(db, sid, uid)) return null;
		return insertDevice(db, sid, uid, name, false, days); // enabled with the rolling window
	});
	return deviceId === null ? null : { deviceId };
}

/**
 * Admin edits an OsmAnd phone's name and/or identifier. device_id never changes, so
 * positions, km_pruned, access rows and the live relay stay valid. Under the same lock as
 * register()/createPhone(), so an identifier is never taken by two rows at once; 'taken'
 * when another row on the server (pending included) has it. 'refused' = not source
 * 'osmand' (Traccar's sync would overwrite an edit); 'missing' = no such device.
 */
export async function editPhone(
	deviceId: number,
	sid: string,
	change: { name?: string; uniqueId?: string }
): Promise<
	| 'missing'
	| 'refused'
	| 'taken'
	| { old: { name: string; uniqueId: string | null }; name: string; uniqueId: string | null }
> {
	const done = await kmTransaction<
		| 'missing'
		| 'refused'
		| 'taken'
		| { old: { name: string; uniqueId: string | null }; name: string; uniqueId: string | null }
	>(async (db) => {
		await registerLock(db, sid);
		const cur = await db.query(
			'SELECT name, unique_id, source FROM km_devices WHERE server_id = $1 AND device_id = $2 FOR UPDATE',
			[sid, deviceId]
		);
		const row = cur.rows[0] as
			| { name: string; unique_id: string | null; source: string }
			| undefined;
		if (!row) return 'missing';
		if (row.source !== 'osmand') return 'refused';
		const name = change.name ?? row.name;
		const uniqueId = change.uniqueId ?? row.unique_id;
		if (change.uniqueId !== undefined && change.uniqueId !== row.unique_id) {
			const dup = await db.query(
				'SELECT 1 FROM km_devices WHERE server_id = $1 AND unique_id = $2 AND device_id <> $3 LIMIT 1',
				[sid, change.uniqueId, deviceId]
			);
			if (dup.rowCount) return 'taken';
		}
		if (change.name !== undefined)
			await writeDeviceFields(db, sid, deviceId, { name: change.name });
		if (change.uniqueId !== undefined)
			await db.query(
				'UPDATE km_devices SET unique_id = $3 WHERE server_id = $1 AND device_id = $2',
				[sid, deviceId, uniqueId]
			);
		return { old: { name: row.name, uniqueId: row.unique_id }, name, uniqueId };
	});
	if (typeof done === 'object') publishListChange();
	return done;
}

/**
 * Remove a pending OsmAnd device that never stored anything. The checks sit in the
 * DELETE itself, so a row with any km_positions/km_pruned data (or a fix time) is never
 * removed. 'refused' = exists but is not removable; 'missing' = no such device.
 */
export async function dismissPhone(
	deviceId: number,
	sid: string = serverId()
): Promise<'refused' | 'missing' | { name: string; uniqueId: string | null }> {
	const done = await kmTransaction<
		'refused' | 'missing' | { name: string; uniqueId: string | null }
	>(async (db) => {
		await registerLock(db, sid);
		const del = await db.query(
			`DELETE FROM km_devices d
			 WHERE d.server_id = $1 AND d.device_id = $2 AND d.source = 'osmand'
			   AND d.disabled AND d.last_fixtime IS NULL
			   AND NOT EXISTS (SELECT 1 FROM km_positions p WHERE p.server_id = d.server_id AND p.deviceid = d.device_id)
			   AND NOT EXISTS (SELECT 1 FROM km_pruned p WHERE p.server_id = d.server_id AND p.deviceid = d.device_id)
			 RETURNING d.name, d.unique_id`,
			[sid, deviceId]
		);
		if (del.rowCount === 0) {
			const ex = await db.query(
				'SELECT 1 FROM km_devices WHERE server_id = $1 AND device_id = $2',
				[sid, deviceId]
			);
			return ex.rowCount ? 'refused' : 'missing';
		}
		await db.query('DELETE FROM km_device_access WHERE server_id = $1 AND device_id = $2', [
			sid,
			deviceId
		]);
		// the id must never come back: lift the allocation sequence to at least this id
		await db.query(
			`SELECT setval('km_osmand_device_seq', GREATEST($1::bigint, (SELECT last_value FROM km_osmand_device_seq)))`,
			[deviceId]
		);
		const row = del.rows[0] as { name: string; unique_id: string | null };
		return { name: row.name, uniqueId: row.unique_id };
	});
	if (typeof done === 'object') publishListChange();
	return done;
}

/** The stored fixes in Traccar's position shape (speed in knots as stored) for the live relay. */
function pushEvent(sid: string, deviceId: number, rows: Fix[]): PushEvent {
	const serverTime = new Date().toISOString();
	return {
		serverId: sid,
		deviceId,
		positions: rows.map((f) => {
			const t = new Date(f.ms).toISOString();
			return {
				id: f.ms,
				deviceId,
				fixTime: t,
				deviceTime: t,
				serverTime,
				latitude: f.lat as number,
				longitude: f.lon as number,
				speed: f.speed,
				course: f.course,
				altitude: f.altitude,
				accuracy: f.accuracy,
				attributes: { ...f.attributes },
				valid: true
			};
		})
	};
}

/**
 * The one insert of pushed fixes. The id is the fix time in ms, so a repeated send stores
 * nothing twice.
 */
async function insertFixes(
	db: Db,
	sid: string,
	deviceId: string | number,
	rows: Fix[]
): Promise<number> {
	const r = await db.query(
		`INSERT INTO km_positions
		   (server_id, id, deviceid, fixtime, lon, lat, speed, course, altitude, accuracy, attributes)
		 SELECT $1::text, t.id, $2::bigint, t.fixtime, t.lon, t.lat, t.speed, t.course,
		        t.altitude, t.accuracy, t.attributes
		 FROM unnest($3::bigint[], $4::timestamp[], $5::float8[], $6::float8[], $7::float8[],
		             $8::float8[], $9::float8[], $10::float8[], $11::text[])
		   AS t(id, fixtime, lon, lat, speed, course, altitude, accuracy, attributes)
		 ON CONFLICT (server_id, deviceid, id) DO NOTHING`,
		[
			sid,
			deviceId,
			rows.map((f) => String(f.ms)),
			rows.map((f) => naiveUtc(f.ms)),
			rows.map((f) => f.lon),
			rows.map((f) => f.lat),
			rows.map((f) => f.speed),
			rows.map((f) => f.course),
			rows.map((f) => f.altitude),
			rows.map((f) => f.accuracy),
			rows.map((f) => JSON.stringify(f.attributes))
		]
	);
	return r.rowCount ?? 0;
}

/**
 * Store fixes for device uid. 'ok' only after the commit; throws StoreError on any DB
 * failure (nothing committed). The transaction is lookup + insert only:
 * km_devices.last_fixtime is maintained by the loader, so concurrent requests for one
 * device do not serialise on a row lock. `now` is the clock a simulated device's ring is
 * turned by.
 */
export async function ingest(
	uid: string,
	fixes: Fix[],
	now: number = Date.now()
): Promise<IngestResult> {
	const sid = serverId();
	await acquireSlot();
	let stored = null as PushEvent | null; // set inside the transaction, published after the commit
	try {
		const result = await kmTransaction(async (db): Promise<IngestResult> => {
			const row = await lookup(db, sid, uid);
			// an imported device takes its fixes from the import endpoints only
			if (!row || row.source === 'import') return 'unknown';
			if (row.disabled) return 'disabled';
			const rows = fixes.filter(storable);
			stored = null;
			if (rows.length) {
				await turnRing(db, sid, row, uid, rows, now);
				await insertFixes(db, sid, row.device_id, rows);
				stored = pushEvent(sid, Number(row.device_id), rows);
			}
			return 'ok';
		}).catch((e: unknown) => {
			throw new StoreError(e instanceof Error ? e.message : String(e));
		});
		if (result === 'unknown' || result === 'disabled') {
			// the switch is read for both refusals so they cost the same
			const registered = await (async () => {
				if (!(await autoRegister()) || result === 'disabled') return false;
				return kmTransaction((db) => register(db, sid, uid));
			})().catch((e: unknown) => {
				throw new StoreError(e instanceof Error ? e.message : String(e));
			});
			if (registered)
				logger.info(`osmand: registered new device ${JSON.stringify(uid)} on ${sid} (disabled)`);
		}
		// Only after the commit: the live relay must never show a fix that was rolled back.
		if (stored) publishPush(stored);
		return result;
	} finally {
		releaseSlot();
	}
}
