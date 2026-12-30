import { describe, it, expect, vi, beforeEach } from 'vitest';

// The DB edge is mocked: kmTransaction runs the callback against a fake client that
// records SQL + params and answers from a scripted queue.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmTransaction: vi.fn() }));
// The admin's switch (osmand.auto_register) and the coverage setter are mocked edges.
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn() }));
vi.mock('$lib/server/devices', () => ({ coverageWindowDays: vi.fn().mockResolvedValue(180) }));

import { kmTransaction } from '$lib/server/storage/kalamapsDb';
import { getEffectiveSetting } from '$lib/server/settings';
import {
	ParseError,
	parseTimestamp,
	parseQuery,
	parseJson,
	naiveUtc,
	asBool,
	storable,
	ingest,
	createPhone,
	editPhone,
	dismissPhone
} from '../../../src/lib/server/osmand';
import { subscribePush, type PushEvent } from '../../../src/lib/shared/pushBus';
import { _resetForTests } from '../../../src/lib/server/security/rateLimiter';
import { GET, POST } from '../../../src/routes/api/osmand/+server';

const txMock = vi.mocked(kmTransaction);
const settingMock = vi.mocked(getEffectiveSetting);
const flag = (on: boolean) => settingMock.mockResolvedValue(on);

const ms = (s: unknown) => parseTimestamp(s);

describe('timestamps', () => {
	it('seconds and ms agree', () => {
		expect(ms('1735718400')).toBe(1735718400000);
		expect(ms('1735718400000')).toBe(1735718400000);
		expect(ms('1735718400.5')).toBe(1735718400500);
	});
	it('ISO forms', () => {
		expect(ms('2025-01-01T00:00:00Z')).toBe(1735689600000);
		expect(ms('2025-01-01T01:00:00+01:00')).toBe(1735689600000);
		expect(ms('2025-01-01T00:00:00')).toBe(1735689600000); // naive = UTC
		expect(ms('2025-01-01T00:00:00.250Z')).toBe(1735689600250);
	});
	it('plain form is UTC', () => {
		expect(ms('2025-01-01 00:00:00')).toBe(1735689600000);
	});
	it('missing is now', () => {
		expect(parseTimestamp(null, 42)).toBe(42);
		expect(parseTimestamp(undefined, 42)).toBe(42);
		expect(parseTimestamp('', 42)).toBe(42);
	});
	it.each(['yesterday', '2025-13-01 00:00:00', '2025-02-30T00:00:00Z', 'nan', 'inf', '1e999'])(
		'garbage %s raises',
		(bad) => {
			expect(() => ms(bad)).toThrow(ParseError);
		}
	);
	it.each(['1e300', '-1e300', '99999999999999999999999999', 1e300])(
		'out of datetime range %s raises',
		(bad) => {
			expect(() => ms(bad)).toThrow(ParseError);
		}
	);
	it('non-scalar and boolean raise', () => {
		expect(() => ms([1])).toThrow(ParseError);
		expect(() => ms({})).toThrow(ParseError);
		expect(() => ms(true)).toThrow(ParseError);
	});
});

describe('naive UTC fixtime string', () => {
	it('is built from UTC fields, never a Date', () => {
		expect(naiveUtc(1735689600000)).toBe('2025-01-01 00:00:00.000');
		expect(naiveUtc(1735689601234)).toBe('2025-01-01 00:00:01.234');
		expect(naiveUtc(0)).toBe('1970-01-01 00:00:00.000');
	});
	it('is independent of the process zone', () => {
		const prev = process.env.TZ;
		process.env.TZ = 'Pacific/Auckland';
		try {
			expect(naiveUtc(1735689600000)).toBe('2025-01-01 00:00:00.000');
		} finally {
			if (prev === undefined) delete process.env.TZ;
			else process.env.TZ = prev;
		}
	});
});

describe('query / form', () => {
	const q = (extra: Record<string, string> = {}) =>
		parseQuery({ id: 'dev1', lat: '47.37', lon: '8.54', timestamp: '1735718400', ...extra });

	it('basic and deviceid alias', () => {
		const [uid, [fix]] = q();
		expect(uid).toBe('dev1');
		expect([fix.lat, fix.lon]).toEqual([47.37, 8.54]);
		expect(parseQuery({ deviceid: 'x', lat: '1', lon: '2' })[0]).toBe('x');
	});
	it('accepts URLSearchParams, first value wins', () => {
		const [uid] = parseQuery(new URLSearchParams('id=a&id=b&lat=1&lon=2'));
		expect(uid).toBe('a');
	});
	it('location param', () => {
		const [, [fix]] = parseQuery({ id: 'd', location: '47.5,8.25', timestamp: '1' });
		expect([fix.lat, fix.lon]).toEqual([47.5, 8.25]);
	});
	it('speed is knots verbatim, course aliases', () => {
		let [, [fix]] = q({ speed: '12.5', bearing: '90', altitude: '400', accuracy: '5' });
		expect([fix.speed, fix.course, fix.altitude, fix.accuracy]).toEqual([12.5, 90, 400, 5]);
		[, [fix]] = q({ heading: '45' });
		expect(fix.course).toBe(45);
	});
	it('attribute mapping and typing', () => {
		const [, [fix]] = q({
			hdop: '1.5',
			batt: '80',
			charge: 'true',
			driverUniqueId: '007',
			valid: 'true',
			foo: '1.5',
			flag: 'false',
			note: 'hello'
		});
		expect({ ...fix.attributes }).toEqual({
			hdop: 1.5,
			batteryLevel: 80,
			charge: true,
			driverUniqueId: '007',
			foo: 1.5,
			flag: false,
			note: 'hello'
		});
	});
	it('a __proto__ key is plain data', () => {
		const [, [fix]] = parseQuery(new URLSearchParams('id=a&__proto__=1'));
		expect(Object.keys(fix.attributes)).toEqual(['__proto__']);
		expect(JSON.stringify(fix.attributes)).toBe('{"__proto__":1}');
	});
	it('no coordinates is a fix that is not stored', () => {
		const [, [fix]] = parseQuery({ id: 'd', timestamp: '5' });
		expect(fix.lat).toBeNull();
		expect(storable(fix)).toBe(false);
	});
	it('null island is not stored', () => {
		const [, [fix]] = q({ lat: '0', lon: '0' });
		expect(storable(fix)).toBe(false);
	});
	it('missing id and bad numbers raise', () => {
		expect(() => parseQuery({ lat: '1', lon: '2' })).toThrow(ParseError);
		expect(() => q({ lat: 'abc' })).toThrow(ParseError);
		expect(() => q({ lat: '91' })).toThrow(ParseError);
		expect(() => q({ lat: 'NaN' })).toThrow(ParseError);
		expect(() => parseQuery({ id: 'd', location: '1,2,3' })).toThrow(ParseError);
	});
	it('id length cap counts characters', () => {
		expect(() => parseQuery({ id: 'a'.repeat(128), lat: '1', lon: '2' })).not.toThrow();
		expect(() => parseQuery({ id: 'a'.repeat(129), lat: '1', lon: '2' })).toThrow(ParseError);
	});
	it.each(['a\x00b', '\xff\x00', 'a\nb', 'a\x7fb'])('control characters in id %j rejected', (uid) => {
		expect(() => parseQuery({ id: uid, lat: '1', lon: '2' })).toThrow(ParseError);
		expect(() => parseJson(body({}, uid))).toThrow(ParseError);
	});
});

function body(locExtra: Record<string, unknown> = {}, deviceId = 'phone') {
	return {
		device_id: deviceId,
		location: {
			timestamp: '2025-01-01T00:00:00Z',
			coords: {
				latitude: 47.0,
				longitude: 8.0,
				altitude: 500.0,
				speed: 10.0,
				heading: 180.0,
				accuracy: 4.0
			},
			...locExtra
		}
	};
}

describe('JSON', () => {
	it('speed converted from m/s to knots, fields mapped', () => {
		const [uid, [fix]] = parseJson(body());
		expect(uid).toBe('phone');
		expect(fix.speed).toBeCloseTo(19.43844, 9);
		expect([fix.course, fix.altitude, fix.accuracy]).toEqual([180, 500, 4]);
		expect(fix.ms).toBe(1735689600000);
	});
	it('negative speed and heading are null', () => {
		const b = body();
		Object.assign(b.location.coords, { speed: -1, heading: -1 });
		const [, [fix]] = parseJson(b);
		expect(fix.speed).toBeNull();
		expect(fix.course).toBeNull();
	});
	it('speed overflow after conversion is rejected', () => {
		const b = body();
		b.location.coords.speed = 1e308;
		expect(() => parseJson(b)).toThrow(ParseError);
	});
	it('out of range timestamp is a parse error', () => {
		expect(() => parseJson(body({ timestamp: '1e300' }))).toThrow(ParseError);
	});
	it('attributes use Traccar names', () => {
		const [, [fix]] = parseJson(
			body({
				event: 'motionchange',
				is_moving: true,
				odometer: 1234.7,
				mock: false,
				activity: { type: 'on_foot' },
				battery: { level: 0.5, is_charging: true },
				alarm: 'sos',
				extras: { n: 3, s: 'x', b: true }
			})
		);
		expect({ ...fix.attributes }).toEqual({
			event: 'motionchange',
			motion: true,
			odometer: 1234,
			mock: false,
			activity: 'on_foot',
			batteryLevel: 50,
			charge: true,
			alarm: 'sos',
			n: 3,
			s: 'x',
			b: true
		});
	});
	it('negative battery level dropped, charge kept', () => {
		const [, [fix]] = parseJson(body({ battery: { level: -1, is_charging: false } }));
		expect(fix.attributes.batteryLevel).toBeUndefined();
		expect(fix.attributes.charge).toBe(false);
	});
	it('flags from strings and numbers; unrecognisable skipped', () => {
		let [, [fix]] = parseJson(
			body({ is_moving: 'false', mock: '1', battery: { level: 0.1, is_charging: 0 } })
		);
		expect(fix.attributes.motion).toBe(false);
		expect(fix.attributes.mock).toBe(true);
		expect(fix.attributes.charge).toBe(false);
		[, [fix]] = parseJson(
			body({ is_moving: 'maybe', mock: [1], battery: { is_charging: 'TRUE' } })
		);
		expect('motion' in fix.attributes).toBe(false);
		expect('mock' in fix.attributes).toBe(false);
		expect(fix.attributes.charge).toBe(true);
	});
	it('batch list', () => {
		const b = body();
		const second = { ...b.location, timestamp: '2025-01-01T00:00:01Z' };
		const batch = { device_id: 'phone', location: [b.location, second] };
		const [, fixes] = parseJson(batch);
		expect(fixes.map((f) => f.ms)).toEqual([1735689600000, 1735689601000]);
	});
	it.each([
		[[]],
		['x'],
		[{ location: {} }],
		[{ device_id: 'd' }],
		[{ device_id: 'd', location: 5 }],
		[{ device_id: 'd', location: { coords: { latitude: 'x', longitude: 1 } } }]
	])('malformed %j raises', (bad) => {
		expect(() => parseJson(bad)).toThrow(ParseError);
	});
});

describe('asBool', () => {
	it('maps flags, null for the rest', () => {
		expect(asBool(true)).toBe(true);
		expect(asBool(0)).toBe(false);
		expect(asBool(2)).toBe(true);
		expect(asBool(' TRUE ')).toBe(true);
		expect(asBool('0')).toBe(false);
		expect(asBool('maybe')).toBeNull();
		expect(asBool([1])).toBeNull();
	});
});

// ── ingest SQL wiring and handler status codes ─────────────────────────────────

type Reply = { rows: Record<string, unknown>[] };
let calls: { sql: string; params: unknown[] | undefined }[];

/** Script the fake client: each query answered by the next reply in order. */
function script(...replies: Reply[]) {
	calls = [];
	const queue = [...replies];
	txMock.mockImplementation(async (fn) => {
		const client = {
			query: async (sql: string, params?: unknown[]) => {
				calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
				return queue.shift() ?? { rows: [] };
			}
		};
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return fn(client as any);
	});
}

const enabled = { rows: [{ device_id: '7', disabled: false }] };
const disabled = { rows: [{ device_id: '7', disabled: true }] };

describe('ingest', () => {
	beforeEach(() => {
		txMock.mockReset();
		settingMock.mockReset();
		flag(false);
		delete process.env.OSMAND_MAX_PENDING;
		delete process.env.OSMAND_SERVER_ID;
	});

	it('enabled device: one multi-row insert with epoch-ms ids and naive UTC fixtimes', async () => {
		script(enabled, { rows: [] });
		const [uid, fixes] = parseJson({
			device_id: 'phone',
			location: [body().location, { ...body().location, timestamp: '2025-01-01T00:00:01Z' }]
		});
		expect(await ingest(uid, fixes)).toBe('ok');
		expect(calls).toHaveLength(2);
		expect(calls[1].sql).toContain('ON CONFLICT (server_id, deviceid, id) DO NOTHING');
		expect(calls[1].sql).not.toContain('last_fixtime');
		const [sid, dev, ids, times, lon, lat, speed] = calls[1].params as unknown[];
		expect([sid, dev]).toEqual(['osmand', '7']);
		expect(ids).toEqual(['1735689600000', '1735689601000']);
		expect(times).toEqual(['2025-01-01 00:00:00.000', '2025-01-01 00:00:01.000']);
		expect(lon).toEqual([8, 8]);
		expect(lat).toEqual([47, 47]);
		expect((speed as number[])[0]).toBeCloseTo(19.43844, 9);
	});

	it('nothing storable: no insert, still ok', async () => {
		script(enabled);
		const [uid, fixes] = parseQuery({ id: 'a', timestamp: '5' });
		expect(await ingest(uid, fixes)).toBe('ok');
		expect(calls).toHaveLength(1);
	});

	it('disabled device stores nothing', async () => {
		script(disabled);
		const [uid, fixes] = parseQuery({ id: 'a', lat: '1', lon: '2' });
		expect(await ingest(uid, fixes)).toBe('disabled');
		expect(calls).toHaveLength(1);
	});

	it('flag on: unknown device registers pending under the advisory lock', async () => {
		flag(true);
		script({ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [{ n: 3 }] }, { rows: [{ device_id: '4' }] });
		const [uid, fixes] = parseQuery({ id: 'newphone', lat: '1', lon: '2' });
		expect(await ingest(uid, fixes)).toBe('unknown');
		expect(settingMock).toHaveBeenCalledWith('osmand.auto_register');
		expect(calls[1].sql).toContain('pg_advisory_xact_lock');
		expect(calls[1].params).toEqual(['osmand_register:osmand']);
		expect(calls[3].sql).toContain('FROM km_deleted_devices'); // marker check, no row
		const insert = calls[5];
		expect(insert.sql).toContain('INSERT INTO km_devices');
		expect(insert.params).toEqual(['osmand', 'newphone', 'newphone', true, null]); // disabled, no window
		expect(insert.sql).toContain("'osmand', false, make_interval"); // h3_enabled off
	});

	it('flag off: unknown id is refused and nothing is inserted', async () => {
		flag(false);
		script({ rows: [] });
		expect(await ingest('x', [])).toBe('unknown');
		expect(calls).toHaveLength(1);
		expect(txMock).toHaveBeenCalledTimes(1);
	});

	it('flag on: no registration at the pending cap', async () => {
		flag(true);
		process.env.OSMAND_MAX_PENDING = '3';
		script({ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [{ n: 3 }] });
		expect(await ingest('x', [])).toBe('unknown');
		expect(calls.some((c) => c.sql.startsWith('INSERT'))).toBe(false);
	});

	it('flag on: a deleted device is not auto-registered again', async () => {
		flag(true);
		// ingest lookup, register lock, lookup, marker check (a row: the admin deleted it)
		script({ rows: [] }, { rows: [] }, { rows: [] }, { rows: [{}], rowCount: 1 } as never);
		expect(await ingest('gone', [])).toBe('unknown');
		expect(calls.some((c) => c.sql.startsWith('INSERT'))).toBe(false);
		const marker = calls[3];
		expect(marker.sql).toContain('FROM km_deleted_devices');
		expect(marker.params).toEqual(['osmand', 'gone']);
	});

	it('disabled device: the switch is read too (same cost as unknown), no registration', async () => {
		flag(true);
		script(disabled);
		expect(await ingest('a', [])).toBe('disabled');
		expect(settingMock).toHaveBeenCalledTimes(1);
		expect(txMock).toHaveBeenCalledTimes(1);
	});

	it('a greenlit (enabled) device is not looked up against the flag', async () => {
		script(enabled, { rows: [] });
		const [uid, fixes] = parseQuery({ id: 'a', lat: '1', lon: '2', timestamp: '5' });
		expect(await ingest(uid, fixes)).toBe('ok');
		expect(settingMock).not.toHaveBeenCalled();
	});

	it('uses OSMAND_SERVER_ID for the lookup', async () => {
		process.env.OSMAND_SERVER_ID = 'phones';
		script(disabled);
		await ingest('a', []);
		expect(calls[0].params).toEqual(['phones', 'a']);
	});
});

describe('live push event', () => {
	beforeEach(() => {
		txMock.mockReset();
		delete process.env.OSMAND_SERVER_ID;
	});

	it('is published once per request after the commit, in Traccar position shape', async () => {
		script(enabled, { rows: [] });
		const got: PushEvent[] = [];
		const off = subscribePush((e) => got.push(e));
		const [uid, fixes] = parseJson({
			device_id: 'phone',
			location: [body().location, { ...body().location, timestamp: '2025-01-01T00:00:01Z' }]
		});
		await ingest(uid, fixes);
		off();
		expect(got).toHaveLength(1);
		expect(got[0].serverId).toBe('osmand');
		expect(got[0].deviceId).toBe(7);
		expect(got[0].positions.map((p) => p.id)).toEqual([1735689600000, 1735689601000]);
		expect(got[0].positions[0]).toMatchObject({
			deviceId: 7,
			fixTime: '2025-01-01T00:00:00.000Z',
			latitude: 47,
			longitude: 8,
			valid: true
		});
		expect(got[0].positions[0].speed).toBeCloseTo(19.43844, 9);
		expect(typeof got[0].positions[0].serverTime).toBe('string');
	});

	it('is not published when the transaction fails, for a disabled device or with nothing storable', async () => {
		const got: PushEvent[] = [];
		const off = subscribePush((e) => got.push(e));
		const [uid, fixes] = parseJson({ device_id: 'phone', location: body().location });
		txMock.mockImplementation(async (fn) => {
			const client = {
				query: async () => ({ rows: [{ device_id: '7', disabled: false }] })
			};
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			await fn(client as any);
			throw new Error('commit failed');
		});
		await expect(ingest(uid, fixes)).rejects.toThrow();
		script(disabled);
		await ingest(uid, fixes);
		script(enabled);
		await ingest(...parseQuery({ id: 'a', timestamp: '5' }));
		off();
		expect(got).toEqual([]);
	});

	it('no listener is no error', async () => {
		script(enabled, { rows: [] });
		const [uid, fixes] = parseJson({ device_id: 'phone', location: body().location });
		expect(await ingest(uid, fixes)).toBe('ok');
	});
});

function ev(method: 'GET' | 'POST', query: string, bodyInit?: BodyInit, ctype?: string) {
	const url = new URL('http://h/api/osmand' + query);
	const headers = new Headers(ctype ? { 'content-type': ctype } : {});
	const request = new Request(url, { method, body: bodyInit, headers });
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return { request, url } as any;
}
const statusOf = async (h: typeof GET, e: ReturnType<typeof ev>) => {
	const r = await h(e);
	expect(await r.text()).toBe('');
	return r.status;
};

describe('handler status codes', () => {
	beforeEach(() => {
		txMock.mockReset();
		settingMock.mockReset();
		flag(false);
		delete process.env.OSMAND_SERVER_ID;
		delete process.env.OSMAND_MAX_PENDING;
	});

	it('GET ok', async () => {
		script(enabled, { rows: [] });
		expect(await statusOf(GET, ev('GET', '?id=a&lat=1&lon=2&timestamp=5'))).toBe(200);
		expect(calls[0].params).toEqual(['osmand', 'a']);
	});

	it('form POST only when the query is empty', async () => {
		script(enabled, { rows: [] });
		const form = 'application/x-www-form-urlencoded';
		expect(await statusOf(POST, ev('POST', '', 'id=a&lat=1&lon=2', form))).toBe(200);
		expect(calls[0].params).toEqual(['osmand', 'a']);
		script(enabled, { rows: [] });
		expect(await statusOf(POST, ev('POST', '?id=q&lat=1&lon=2', 'id=body', form))).toBe(200);
		expect(calls[0].params).toEqual(['osmand', 'q']);
	});

	it('JSON ok, unknown is 404, disabled is 404', async () => {
		const json = JSON.stringify(body());
		script(enabled, { rows: [] });
		expect(await statusOf(POST, ev('POST', '', json, 'application/json'))).toBe(200);
		script({ rows: [] }, { rows: [] }, { rows: [] }, { rows: [{ n: 99 }] });
		expect(await statusOf(POST, ev('POST', '', json, 'application/json'))).toBe(404);
		script(disabled);
		expect(await statusOf(POST, ev('POST', '', json, 'application/json; charset=utf-8'))).toBe(404);
	});

	it('query path unknown and disabled are 400', async () => {
		script(disabled);
		expect(await statusOf(GET, ev('GET', '?id=a&lat=1&lon=2'))).toBe(400);
		script({ rows: [] }, { rows: [] }, { rows: [] }, { rows: [{ n: 99 }] });
		expect(await statusOf(GET, ev('GET', '?id=a&lat=1&lon=2'))).toBe(400);
	});

	it('parse errors are 400 and the DB is untouched', async () => {
		txMock.mockReset();
		expect(await statusOf(GET, ev('GET', '?lat=1&lon=2'))).toBe(400);
		expect(await statusOf(POST, ev('POST', '', '{not json', 'application/json'))).toBe(400);
		expect(
			await statusOf(POST, ev('POST', '', new Uint8Array([0xff, 0xfe]), 'application/json'))
		).toBe(400);
		expect(await statusOf(POST, ev('POST', '', '[]', 'application/json'))).toBe(400);
		expect(await statusOf(POST, ev('POST', '', '"x"', 'application/json'))).toBe(400);
		expect(await statusOf(GET, ev('GET', '?id=a%00b&lat=1&lon=2'))).toBe(400);
		expect(txMock).not.toHaveBeenCalled();
	});

	it('any DB error is 503', async () => {
		txMock.mockRejectedValue(new Error('db down'));
		expect(await statusOf(GET, ev('GET', '?id=a&lat=1&lon=2'))).toBe(503);
	});

	it('oversized declared body is 413', async () => {
		const big = new Request('http://h/api/osmand', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'content-length': String(513 * 1024) },
			body: 'x'
		});
		expect(await statusOf(POST, { request: big, url: new URL(big.url) } as never)).toBe(413);
	});
});

describe('refused-request limit', () => {
	beforeEach(() => {
		txMock.mockReset();
		settingMock.mockReset();
		flag(false);
		_resetForTests();
		delete process.env.OSMAND_SERVER_ID;
	});

	const from = (addr: string, query: string) => {
		const e = ev('GET', query);
		e.getClientAddress = () => addr;
		return e;
	};
	const refuse = (addr: string) => GET(from(addr, '?lat=1&lon=2')); // no id: parse error

	it('answers 429 with Retry-After after 300 refusals, per address', async () => {
		for (let i = 0; i < 300; i++) expect((await refuse('192.0.2.1')).status).toBe(400);
		const r = await refuse('192.0.2.1');
		expect(r.status).toBe(429);
		expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await refuse('192.0.2.2')).status).toBe(400);
	});

	it('counts at the gate: a concurrent burst past the cap gets 429 before any DB call', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		txMock.mockImplementation(async (fn) => {
			await gate;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return fn({ query: async () => ({ rows: [] }) } as any);
		});
		const statuses: number[] = [];
		const all = Array.from({ length: 350 }, () =>
			Promise.resolve(GET(from('192.0.2.9', '?id=ghost&lat=1&lon=2'))).then((r) => statuses.push(r.status))
		);
		await new Promise((r) => setTimeout(r, 50));
		expect(statuses).toEqual(Array(50).fill(429)); // beyond the cap, answered with the DB still blocked
		expect(txMock.mock.calls.length).toBeLessThanOrEqual(8); // slot-limited, not 300
		release();
		await Promise.all(all);
		expect(statuses.filter((s) => s === 400)).toHaveLength(300);
	});

	it('accepted (200) and 503 requests leave the count unchanged', async () => {
		for (let i = 0; i < 350; i++) {
			script(enabled, { rows: [] });
			expect((await GET(from('192.0.2.7', '?id=a&lat=1&lon=2'))).status).toBe(200);
		}
		txMock.mockReset();
		txMock.mockRejectedValue(new Error('db down'));
		for (let i = 0; i < 350; i++)
			expect((await GET(from('192.0.2.7', '?id=a&lat=1&lon=2'))).status).toBe(503);
		script(enabled, { rows: [] });
		expect((await GET(from('192.0.2.7', '?id=a&lat=1&lon=2'))).status).toBe(200);
	});

	it('counts unknown and disabled devices, not accepted fixes', async () => {
		for (let i = 0; i < 400; i++) {
			script(enabled, { rows: [] });
			expect((await GET(from('192.0.2.3', '?id=a&lat=1&lon=2'))).status).toBe(200);
		}
		for (let i = 0; i < 300; i++) {
			script(disabled);
			expect((await GET(from('192.0.2.3', '?id=a&lat=1&lon=2'))).status).toBe(400);
		}
		txMock.mockReset();
		expect((await GET(from('192.0.2.3', '?id=a&lat=1&lon=2'))).status).toBe(429);
		expect(txMock).not.toHaveBeenCalled();
	});
});

describe('createPhone', () => {
	beforeEach(() => {
		txMock.mockReset();
		delete process.env.OSMAND_SERVER_ID;
	});

	it('inserts an enabled device with the window in the one locked transaction', async () => {
		script({ rows: [] }, { rows: [] }, { rows: [{ device_id: '9' }] });
		expect(await createPhone('Kala phone', 'abc123')).toEqual({ deviceId: 9 });
		expect(calls).toHaveLength(3);
		expect(calls[0].params).toEqual(['osmand_register:osmand']); // same lock as register()
		expect(calls[2].sql).toContain('GREATEST(COALESCE(max(device_id), 0) + 1');
		expect(calls[2].params).toEqual(['osmand', 'Kala phone', 'abc123', false, 180]);
	});

	it('existing unique id (pending or not) gives null and writes nothing', async () => {
		script({ rows: [] }, disabled);
		expect(await createPhone('n', 'abc123')).toBeNull();
		expect(calls.some((c) => c.sql.startsWith('INSERT'))).toBe(false);
	});

	it('concurrent adds take the lock and allocate max+1 inside one statement', async () => {
		// Two adds with one lock: the second sees the first one's row after the lock is released.
		let held = Promise.resolve();
		const rows: string[] = [];
		txMock.mockImplementation(async (fn) => {
			const prev = held;
			let release!: () => void;
			held = new Promise<void>((r) => (release = r));
			await prev; // models pg_advisory_xact_lock: one transaction at a time
			try {
				const client = {
					query: async (sql: string, params?: unknown[]) => {
						if (sql.includes('FROM km_devices WHERE server_id = $1 AND unique_id'))
							return { rows: rows.includes(params![1] as string) ? [{ device_id: '1', disabled: true }] : [] };
						if (sql.startsWith('INSERT')) {
							rows.push(params![2] as string);
							return { rows: [{ device_id: String(rows.length) }] };
						}
						return { rows: [] };
					}
				};
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				return await fn(client as any);
			} finally {
				release();
			}
		});
		const out = await Promise.all([createPhone('a', 'same'), createPhone('b', 'same'), createPhone('c', 'other')]);
		expect(out.filter((x) => x === null)).toHaveLength(1);
		expect(out.filter(Boolean).map((x) => x!.deviceId).sort()).toEqual([1, 2]);
	});
});

describe('editPhone', () => {
	beforeEach(() => {
		txMock.mockReset();
		delete process.env.OSMAND_SERVER_ID;
	});
	const cur = (source = 'osmand') => ({ rows: [{ name: 'Old', unique_id: 'old1', source }] }) as never;

	it('takes the register lock, checks the identifier on the server, then updates in place', async () => {
		script({ rows: [] }, cur(), { rows: [] }, cur(), { rows: [] }, { rows: [] });
		expect(await editPhone(3, 'osmand', { name: 'New', uniqueId: 'new1' })).toEqual({
			old: { name: 'Old', uniqueId: 'old1' },
			name: 'New',
			uniqueId: 'new1'
		});
		expect(calls[0].params).toEqual(['osmand_register:osmand']); // same lock as register()/createPhone()
		expect(calls[1].sql).toContain('FOR UPDATE');
		expect(calls[2].sql).toContain('unique_id = $2 AND device_id <> $3');
		expect(calls[2].params).toEqual(['osmand', 'new1', 3]);
		// the name by the writer of every detail, the identifier beside it; device_id is only the key
		expect(calls[4].sql).toContain('UPDATE km_devices SET name = $3, attributes = $4');
		expect(calls[4].params).toEqual(['osmand', 3, 'New', {}]); // a phone records no change
		expect(calls[5].sql).toContain('SET unique_id = $3');
		expect(calls[5].params).toEqual(['osmand', 3, 'new1']);
	});

	it('a name-only edit skips the duplicate check and keeps the identifier', async () => {
		script({ rows: [] }, cur(), { rows: [] });
		expect(await editPhone(3, 'osmand', { name: 'New' })).toMatchObject({ name: 'New', uniqueId: 'old1' });
		expect(calls.some((c) => c.sql.includes('device_id <>'))).toBe(false);
	});

	it('taken: another row (pending too) has the identifier; nothing is updated', async () => {
		script({ rows: [] }, cur(), { rows: [{ '?column?': 1 }], rowCount: 1 } as never);
		expect(await editPhone(3, 'osmand', { uniqueId: 'new1' })).toBe('taken');
		expect(calls.some((c) => c.sql.startsWith('UPDATE'))).toBe(false);
	});

	it('refuses a non-osmand row and reports a missing one', async () => {
		script({ rows: [] }, cur('traccar'));
		expect(await editPhone(3, 'osmand', { name: 'x' })).toBe('refused');
		expect(calls.some((c) => c.sql.startsWith('UPDATE'))).toBe(false);
		script({ rows: [] }, { rows: [] });
		expect(await editPhone(3, 'osmand', { name: 'x' })).toBe('missing');
	});
});

describe('dismissPhone', () => {
	beforeEach(() => {
		txMock.mockReset();
		delete process.env.OSMAND_SERVER_ID;
	});

	const gone = { rows: [{ name: 'Kala phone', unique_id: 'abc' }], rowCount: 1 } as never;

	it('deletes the row and its access rows when the guards pass; returns who it was', async () => {
		script({ rows: [] }, gone, { rows: [] }, { rows: [] });
		expect(await dismissPhone(5)).toEqual({ name: 'Kala phone', uniqueId: 'abc' });
		const del = calls[1].sql;
		for (const guard of [
			"source = 'osmand'",
			'd.disabled',
			'last_fixtime IS NULL',
			'FROM km_positions',
			'FROM km_pruned',
			'RETURNING d.name, d.unique_id'
		])
			expect(del).toContain(guard);
		expect(calls[2].sql).toContain('DELETE FROM km_device_access');
		expect(calls[3].sql).toContain("setval('km_osmand_device_seq'");
		expect(calls[3].params).toEqual([5]);
	});

	it('refuses a device the guards exclude, and reports a missing one', async () => {
		script({ rows: [] }, { rows: [], rowCount: 0 } as never, { rows: [{}], rowCount: 1 } as never);
		expect(await dismissPhone(5)).toBe('refused');
		expect(calls.some((c) => c.sql.includes('km_device_access'))).toBe(false);
		script({ rows: [] }, { rows: [], rowCount: 0 } as never, { rows: [], rowCount: 0 } as never);
		expect(await dismissPhone(5)).toBe('missing');
	});
});

describe('device id allocation is monotonic', () => {
	it('a dismissed highest id is not handed to the next phone', async () => {
		delete process.env.OSMAND_SERVER_ID;
		// a fake km_devices + sequence honouring the SQL rules: id = GREATEST(max+1, nextval)
		const rows = new Map<number, string>([[1, 'a'], [2, 'b']]);
		let seq = 0;
		txMock.mockImplementation(async (fn) => {
			const client = {
				query: async (sql: string, params?: unknown[]) => {
					if (sql.includes('FROM km_devices WHERE server_id = $1 AND unique_id'))
						return { rows: [] };
					if (sql.startsWith('INSERT INTO km_devices')) {
						const id = Math.max(Math.max(0, ...rows.keys()) + 1, ++seq);
						rows.set(id, params![2] as string);
						return { rows: [{ device_id: String(id) }] };
					}
					if (sql.startsWith('DELETE FROM km_devices')) {
						rows.delete(params![1] as number);
						return { rows: [{ name: 'n', unique_id: 'u' }], rowCount: 1 };
					}
					if (sql.includes('setval'))
						seq = Math.max(seq, params![0] as number);
					return { rows: [], rowCount: 0 };
				}
			};
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return fn(client as any);
		});
		const first = await createPhone('x', 'x1');
		expect(first).toEqual({ deviceId: 3 });
		await dismissPhone(3);
		expect(await createPhone('y', 'y1')).toEqual({ deviceId: 4 });
	});
});
