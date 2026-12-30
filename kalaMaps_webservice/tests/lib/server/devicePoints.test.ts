import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const kmQuery = vi.hoisted(() => vi.fn());
const getUserDeviceRefs = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery }));
vi.mock('$lib/server/devices', () => ({ getUserDeviceRefs }));
vi.mock('$lib/logger', () => ({
	logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() }
}));

interface Db {
	/** pg_stats entries per table: deviceid -> frequency; a table left out is never analysed. */
	stats?: Record<string, Record<number, number>>;
	/** Real row counts per table and "serverId:deviceId". */
	counts?: Record<string, Record<string, number>>;
	devices?: { server_id: string; device_id: number }[];
	fail?: boolean;
}

/** Answers the queries of backfillProgress and devicePoints from a small model. */
function database({ stats = {}, counts = {}, devices = [], fail = false }: Db) {
	kmQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
		if (sql.includes('FROM km_workers')) return { rows: [] };
		if (sql.includes('FROM km_devices d')) {
			const [servers, , ids] = params as [string[] | null, unknown, number[]];
			const wanted = servers?.map((s, i) => `${s}:${ids[i]}`);
			return {
				rows: devices.filter((d) => !wanted || wanted.includes(`${d.server_id}:${d.device_id}`))
			};
		}
		if (sql.includes('FROM pg_stats')) {
			if (fail) throw new Error('canceling statement due to statement timeout');
			const s = stats[params[0] as string];
			return {
				rows: s ? [{ ids: Object.keys(s), freqs: Object.values(s) }] : []
			};
		}
		if (sql.includes('pg_stat_user_tables')) {
			// wiped counters, as after crash recovery: 1000 rows/page x 1000 pages
			return {
				rows: [
					{
						n_live_tup: '37',
						reltuples: 500_000,
						relpages: 500,
						pages: 1000,
						counters_reset: true,
						written: '0'
					}
				]
			};
		}
		if (sql.includes('unnest(')) {
			const table = /FROM (km_positions|km_pruned) p/.exec(sql)![1];
			const [servers, ids, bound] = params as [string[], number[], number];
			return {
				rows: servers.map((server_id, i) => ({
					server_id,
					deviceid: String(ids[i]),
					n: String(Math.min(counts[table]?.[`${server_id}:${ids[i]}`] ?? 0, bound))
				}))
			};
		}
		throw new Error(`unexpected query: ${sql}`);
	});
}

const sqlCalls = (part: string) => kmQuery.mock.calls.filter((c) => String(c[0]).includes(part));
/** The "serverId:deviceId" pairs the bounded counts were run for. */
const counted = () =>
	sqlCalls(') bounded').flatMap((c) => {
		const [servers, ids] = c[1] as [string[], number[]];
		return servers.map((s, i) => `${s}:${ids[i]}`);
	});

const ref = (serverId: string, deviceId: number) => ({ serverId, deviceId });

// a fresh module per test: the cache and the logged-once flag live in it
const load = () => import('$lib/server/devicePoints');

beforeEach(() => {
	vi.resetModules();
	kmQuery.mockReset();
	warn.mockReset();
	getUserDeviceRefs.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('devicePoints: the estimate', () => {
	it("takes a listed device's share of the table estimate without counting it", async () => {
		database({ stats: { km_positions: { 1: 0.25 }, km_pruned: { 1: 0.1 } } });
		const { devicePoints } = await load();
		const p = await devicePoints([ref('a', 1)]);
		expect(p.get('a:1')).toEqual({
			raw: { n: 250_000, kind: 'estimate' },
			kept: { n: 100_000, kind: 'estimate' }
		});
		expect(sqlCalls('unnest(')).toHaveLength(0);
	});

	it('counts a device missing from the list', async () => {
		database({
			stats: { km_positions: { 1: 0.5 }, km_pruned: { 1: 0.5 } },
			counts: { km_positions: { 'a:2': 42 }, km_pruned: { 'a:2': 7 } }
		});
		const { devicePoints } = await load();
		const p = await devicePoints([ref('a', 1), ref('a', 2)]);
		expect(p.get('a:2')).toEqual({
			raw: { n: 42, kind: 'exact' },
			kept: { n: 7, kind: 'exact' }
		});
		expect(counted()).toEqual(['a:2', 'a:2']);
	});

	it('counts both devices of an id used on two servers', async () => {
		database({
			stats: { km_positions: { 3: 0.9 }, km_pruned: { 3: 0.9 } },
			counts: { km_positions: { 'a:3': 10, 'b:3': 20 } }
		});
		const { devicePoints } = await load();
		const p = await devicePoints([ref('a', 3), ref('b', 3)]);
		expect(p.get('a:3')!.raw).toEqual({ n: 10, kind: 'exact' });
		expect(p.get('b:3')!.raw).toEqual({ n: 20, kind: 'exact' });
	});

	it('counts where a table was never analysed', async () => {
		database({
			stats: { km_positions: { 1: 0.5 } },
			counts: { km_pruned: { 'a:1': 5 } }
		});
		const { devicePoints } = await load();
		const p = await devicePoints([ref('a', 1)]);
		expect(p.get('a:1')).toEqual({
			raw: { n: 500_000, kind: 'estimate' },
			kept: { n: 5, kind: 'exact' }
		});
	});

	it('stops at the bound and says so', async () => {
		database({ counts: { km_positions: { 'a:1': 5_000_000 } } });
		const { devicePoints, POINT_COUNT_BOUND } = await load();
		const p = await devicePoints([ref('a', 1)]);
		expect(p.get('a:1')!.raw).toEqual({ n: POINT_COUNT_BOUND, kind: 'atLeast' });
		const [sql, params] = sqlCalls('unnest(')[0];
		expect(sql).toContain('LIMIT $3) bounded');
		expect((params as unknown[])[2]).toBe(POINT_COUNT_BOUND);
	});
});

describe('devicePoints: cache', () => {
	it('reads once per minute for the same devices', async () => {
		vi.useFakeTimers();
		database({});
		const { devicePoints } = await load();
		const devs = [ref('a', 1), ref('a', 2)];
		await Promise.all([devicePoints(devs), devicePoints(devs)]);
		const first = kmQuery.mock.calls.length;
		vi.advanceTimersByTime(59_000);
		await devicePoints([...devs].reverse());
		expect(kmQuery.mock.calls.length).toBe(first);
		vi.advanceTimersByTime(1000);
		await devicePoints(devs);
		expect(kmQuery.mock.calls.length).toBe(2 * first);
	});

	it('keeps another set of devices apart', async () => {
		database({ counts: { km_positions: { 'a:2': 9 } } });
		const { devicePoints } = await load();
		await devicePoints([ref('a', 1)]);
		const p = await devicePoints([ref('a', 2)]);
		expect(p.get('a:2')!.raw.n).toBe(9);
	});
});

const get = async (user: { id: number; isAdmin: boolean }) => {
	const { GET } = await import('../../../src/routes/(protected)/api/status/[kind]/+server');
	const res = await GET({ params: { kind: 'progress' }, locals: { user } } as never);
	return res.json();
};

const DEVICES = [
	{ server_id: 'a', device_id: 1 },
	{ server_id: 'a', device_id: 2 }
];

describe('progress endpoint', () => {
	it('carries the points of the devices the viewer may see, and of no other', async () => {
		database({ devices: DEVICES, counts: { km_positions: { 'a:2': 3 } } });
		getUserDeviceRefs.mockResolvedValue([ref('a', 2)]);
		const body = await get({ id: 7, isAdmin: false });
		expect(getUserDeviceRefs).toHaveBeenCalledWith(7);
		expect(body.devices.map((d: { deviceId: number }) => d.deviceId)).toEqual([2]);
		expect(body.devices[0].points.raw).toEqual({ n: 3, kind: 'exact' });
		expect(counted()).toEqual(['a:2', 'a:2']);
	});

	it('answers without points when their query fails, logging once', async () => {
		vi.useFakeTimers();
		database({ devices: DEVICES, fail: true });
		for (let i = 0; i < 2; i++) {
			const body = await get({ id: 1, isAdmin: true });
			expect(body.devices).toHaveLength(2);
			expect(body.aggregate).toBeDefined();
			expect(body.devices[0]).not.toHaveProperty('points');
			vi.advanceTimersByTime(60_000);
		}
		expect(sqlCalls('FROM pg_stats').length).toBe(4);
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
