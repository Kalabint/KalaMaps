import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// relayDb (the push devices' reads, the rights, the upstream) talks to its own
// pg.Pool; the Traccar device list goes through kmQuery; Traccar itself is fetch.
const pgQuery = vi.hoisted(() => vi.fn());
vi.mock('pg', () => ({
	default: {
		Pool: class {
			query = pgQuery;
			on() {}
		}
	}
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { GET } from '../../../src/routes/(protected)/api/live-bridge/+server';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

let upstream = true;
/** Push devices with a fix in the window, as (server_id, device_id). */
let pushDevices: [string, number][] = [];
/** Traccar devices with a fix in the window. */
let traccarDevices: number[] = [];
let access: { server: string; device_id: number; kind: 'allow' | 'block' }[] = [];
let pushFails = false;
let fetched: string[] = [];

const sqlOf = (sql: unknown) => String(sql).replace(/\s+/g, ' ');
const positionsQuery = () => pgQuery.mock.calls.find((c) => sqlOf(c[0]).includes('km_positions'));

pgQuery.mockImplementation(async (raw: string, params: unknown[] = []) => {
	const sql = sqlOf(raw);
	let rows: unknown[] = [];
	if (sql.includes('km_positions')) {
		if (pushFails) throw new Error('db down');
		const [servers, ids] = params as [string[], number[]];
		rows = servers.map((server_id, i) => ({
			server_id,
			device_id: String(ids[i]),
			fix_time: iso(NOW - 1000 * ids[i]),
			lat: 47,
			lon: 8,
			speed: ids[i] === 7 ? null : 5,
			altitude: null
		}));
	} else if (sql.includes('FROM km_devices d')) {
		rows = pushDevices
			.filter(([s, d]) => params.length === 1 || (s === params[1] && d === params[2]))
			.map(([server_id, device_id]) => ({ server_id, device_id: String(device_id) }));
	} else if (sql.includes('km_device_access')) {
		rows = access.filter((a) => a.server === params[0]);
	} else if (sql.includes('km_connections') && upstream) {
		rows = [
			{ server_id: 'tc', api_url: 'http://tc/api', internal_base: null, service_token: 't' }
		];
	}
	return { rowCount: rows.length, rows };
});

vi.mocked(kmQuery).mockImplementation((async (sql: string, params: unknown[]) => {
	const allowed = sql.includes('ANY(') ? (params[2] as number[]) : null;
	const one = /device_id = \$\d/.test(sql) ? (params.at(-1) as number) : null;
	const rows = traccarDevices
		.filter((d) => (!allowed || allowed.includes(d)) && (one === null || d === one))
		.map((d) => ({ device_id: String(d) }));
	return { rows, rowCount: rows.length };
}) as never);

type Body = {
	serverId: string | null;
	positions: { serverId?: string; deviceId: number; speed: number; fixTime: string }[];
	categories: Record<string, string>;
};
async function get(qs = '', user = { id: 1, isAdmin: true }): Promise<Body> {
	const res = (await GET({
		locals: { user },
		url: new URL(`http://x/api/live-bridge?${qs}`)
	} as never)) as Response;
	expect(res.status).toBe(200);
	return res.json();
}
const keys = (b: Body) => b.positions.map((p) => `${p.serverId ?? b.serverId}:${p.deviceId}`).sort();

describe('GET /api/live-bridge', () => {
	beforeEach(() => {
		vi.spyOn(Date, 'now').mockReturnValue(NOW);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		pgQuery.mockClear();
		upstream = true;
		pushDevices = [];
		traccarDevices = [];
		access = [];
		pushFails = false;
		fetched = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				fetched.push(url);
				if (url.endsWith('/devices'))
					return new Response(JSON.stringify([{ id: 1, category: 'car' }]));
				const id = Number(new URL(url).searchParams.get('deviceId'));
				return new Response(
					JSON.stringify([
						{ deviceId: id, latitude: 47, longitude: 8, fixTime: iso(NOW - 500), speed: 3 }
					])
				);
			})
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('push devices only, without an upstream: each position names its server', async () => {
		upstream = false;
		pushDevices = [
			['osmand', 7],
			['osmand', 4]
		];
		const b = await get();
		expect(b.serverId).toBeNull();
		expect(b.categories).toEqual({});
		// Time-ordered; a fix without speed reads 0.
		expect(b.positions).toEqual([
			{
				serverId: 'osmand',
				deviceId: 7,
				latitude: 47,
				longitude: 8,
				fixTime: iso(NOW - 7000),
				speed: 0
			},
			{
				serverId: 'osmand',
				deviceId: 4,
				latitude: 47,
				longitude: 8,
				fixTime: iso(NOW - 4000),
				speed: 5
			}
		]);
		expect(fetched).toEqual([]);
	});

	it('reads km_positions bounded to the window, spikes out, one fix per second', async () => {
		upstream = false;
		pushDevices = [['osmand', 4]];
		await get(`from=${NOW - 30_000}`);
		const [sql, params] = positionsQuery()!;
		expect(sqlOf(sql)).toContain('q.server_id = d.server_id AND q.deviceid = d.device_id');
		expect(sqlOf(sql)).toContain('q.fixtime >= $3 AND q.fixtime <= $4');
		expect(sqlOf(sql)).toContain('q.is_spike IS NOT TRUE');
		expect(sqlOf(sql)).toContain("DISTINCT ON (date_trunc('second', q.fixtime))");
		expect(params.slice(2)).toEqual([iso(NOW - 30_000), iso(NOW)]);
		const devices = pgQuery.mock.calls.map((c) => sqlOf(c[0])).find((s) => s.includes('d.last_'));
		expect(devices).toContain("d.source <> 'traccar'");
		expect(devices).toContain('d.last_fixtime >= $1');
	});

	it('Traccar only: no position carries a serverId', async () => {
		traccarDevices = [1];
		const b = await get();
		expect(b).toEqual({
			serverId: 'tc',
			categories: { '1': 'car' },
			positions: [
				{ deviceId: 1, latitude: 47, longitude: 8, fixTime: iso(NOW - 500), speed: 3 }
			]
		});
		expect(positionsQuery()).toBeUndefined();
	});

	it('both sources in one time-ordered answer', async () => {
		traccarDevices = [1];
		pushDevices = [['osmand', 4]];
		const b = await get();
		expect(b.positions.map((p) => [p.serverId, p.deviceId])).toEqual([
			['osmand', 4],
			[undefined, 1]
		]);
	});

	it('non-admin: allow minus block, on each server', async () => {
		traccarDevices = [1, 2, 3];
		pushDevices = [
			['osmand', 4],
			['osmand', 5],
			['osmand', 6]
		];
		access = [
			{ server: 'tc', device_id: 1, kind: 'allow' },
			{ server: 'tc', device_id: 2, kind: 'allow' },
			{ server: 'tc', device_id: 2, kind: 'block' },
			{ server: 'osmand', device_id: 4, kind: 'allow' },
			{ server: 'osmand', device_id: 5, kind: 'allow' },
			{ server: 'osmand', device_id: 5, kind: 'block' }
		];
		expect(keys(await get('', { id: 9, isAdmin: false }))).toEqual(['osmand:4', 'tc:1']);
	});

	it('`device` narrows to a Traccar device', async () => {
		traccarDevices = [1, 2];
		pushDevices = [['osmand', 4]];
		expect(keys(await get('device=tc:2'))).toEqual(['tc:2']);
	});

	it('`device` narrows to a push device, without a Traccar read', async () => {
		traccarDevices = [1, 4];
		pushDevices = [
			['osmand', 4],
			['osmand', 5]
		];
		expect(keys(await get('device=osmand:4'))).toEqual(['osmand:4']);
		expect(fetched).toEqual([]);
	});

	it('`device` bad or not granted: no positions', async () => {
		traccarDevices = [1];
		pushDevices = [['osmand', 4]];
		for (const d of ['', '4', 'osmand:', 'osmand:x'])
			expect(await get(`device=${d}`)).toEqual({ serverId: null, positions: [], categories: {} });
		expect(pgQuery).not.toHaveBeenCalled();
		const user = { id: 9, isAdmin: false };
		expect((await get('device=osmand:4', user)).positions).toEqual([]);
		expect((await get('device=tc:1', user)).positions).toEqual([]);
		expect(positionsQuery()).toBeUndefined();
		expect(fetched.filter((u) => u.includes('/positions'))).toEqual([]);
	});

	it('one source failing keeps the other', async () => {
		traccarDevices = [1];
		pushDevices = [['osmand', 4]];
		pushFails = true;
		expect(keys(await get())).toEqual(['tc:1']);

		pushFails = false;
		vi.mocked(kmQuery).mockRejectedValueOnce(new Error('boom'));
		expect(keys(await get())).toEqual(['osmand:4']);
	});

	it('a failure with nothing to send fails the request', async () => {
		upstream = false;
		pushDevices = [['osmand', 4]];
		pushFails = true;
		await expect(get()).rejects.toThrow('db down');
	});
});
