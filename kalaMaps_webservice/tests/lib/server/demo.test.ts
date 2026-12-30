import { describe, it, expect, vi, beforeEach } from 'vitest';

// Who may load the demo data, when it is refused, and what it asks of the loader. The
// database and the device functions are mocked edges.
const query = vi.fn();
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	// the tile route's, for the header it writes
	kmQueryLong: vi.fn(async () => ({ rows: [{ mvt: Buffer.alloc(0) }] })),
	resolvePrunedTier: vi.fn(async () => ({ level: 3, tolerance: 1 })),
	kmTransaction: vi.fn((fn) => fn({ query }))
}));
vi.mock('$lib/server/osmand', () => ({
	insertDevice: vi.fn(),
	registerLock: vi.fn(),
	serverId: () => 'osmand'
}));
vi.mock('$lib/server/demoTaxi', () => ({ startDemoTaxi: vi.fn(), stopDemoTaxi: vi.fn() }));
vi.mock('$lib/server/devices', () => ({
	coverageWindowDays: vi.fn(async () => 30),
	deleteDevice: vi.fn(),
	getAllDeviceRefs: vi.fn(async () => [{ serverId: 'osmand', deviceId: 1 }]),
	getUserDeviceRefs: vi.fn()
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { GET as tile } from '../../../src/routes/(protected)/api/v1/mvt/[z]/[x]/[y].mvt/+server';
import { DELETE, GET, POST } from '../../../src/routes/(protected)/api/demo/+server';
import { insertDevice } from '$lib/server/osmand';
import { deleteDevice } from '$lib/server/devices';
import { startDemoTaxi, stopDemoTaxi } from '$lib/server/demoTaxi';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { isDemoId } from '$lib/shared/demo';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ev = (isAdmin: boolean): any => ({ locals: { user: { id: 4, isAdmin } } });
const status = (p: Promise<Response>) => p.then((r) => r.status).catch((e) => e.status);

beforeEach(() => {
	vi.clearAllMocks();
	query.mockResolvedValue({ rows: [] });
});

describe('/api/demo', () => {
	it('is for administrators', async () => {
		for (const handler of [GET, POST, DELETE]) expect(await status(handler(ev(false)))).toBe(403);
		expect(query).not.toHaveBeenCalled();
		expect(deleteDevice).not.toHaveBeenCalled();
	});

	it.each([
		['a device exists', { devices: true, removing: false }],
		['the positions are still being removed', { devices: false, removing: true }]
	])('adds nothing while %s', async (_, taken) => {
		query.mockResolvedValueOnce({ rows: [taken] });
		expect(await status(POST(ev(true)))).toBe(409);
		expect(insertDevice).not.toHaveBeenCalled();
		expect(query).toHaveBeenCalledTimes(1);
	});

	it('adds four import devices, two taxis that send and one job for their history', async () => {
		query.mockResolvedValueOnce({ rows: [{ devices: false, removing: false }] });
		let id = 0;
		vi.mocked(insertDevice).mockImplementation(async () => ++id);
		expect(await status(POST(ev(true)))).toBe(201);
		const added = vi.mocked(insertDevice).mock.calls;
		// no source given: a phone
		const sources = ['import', 'import', 'import', 'import', undefined, undefined];
		expect(added.map((c) => c[6])).toEqual(sources);
		expect(added.every((c) => isDemoId(c[2]))).toBe(true);
		// a taxi is a phone, with a phone's coverage window
		expect(added.map((c) => c[5])).toEqual([null, null, null, null, 30, 30]);
		expect(added.slice(4).map((c) => c[2])).toEqual(['demo:taxi1', 'demo:taxi2']);
		expect(startDemoTaxi).toHaveBeenCalledTimes(1);
		expect(query).toHaveBeenCalledTimes(2);
		const [sql, [params, user]] = query.mock.calls[1];
		expect(sql).toContain("'loader.demo'");
		expect(user).toBe(4);
		// not device_ids, by which a deleted device cancels a job
		expect(JSON.parse(params)).toEqual({
			server_id: 'osmand',
			demo_devices: [1, 2, 3, 4, 5, 6],
			now: expect.any(Number)
		});
	});

	it.each([
		['queued', null, { loading: true, pct: 0, failed: false }],
		['running', 45, { loading: true, pct: 45, failed: false }],
		['done', 100, { loading: false, pct: 100, failed: false }],
		['failed', 9, { loading: false, pct: 9, failed: true }]
	])('says how far a %s job is', async (job, pct, expected) => {
		vi.mocked(kmQuery).mockResolvedValue({ rows: [{ devices: 4, status: job, pct }] } as never);
		expect(await (await GET(ev(true))).json()).toEqual({ devices: 4, ...expected });
	});

	it('removes each demo device as any device is deleted', async () => {
		vi.mocked(kmQuery).mockResolvedValue({
			rows: [
				{ server_id: 'osmand', device_id: '5' },
				{ server_id: 'osmand', device_id: '6' }
			]
		} as never);
		expect(await status(DELETE(ev(true)))).toBe(200);
		expect(stopDemoTaxi).toHaveBeenCalled();
		expect(vi.mocked(deleteDevice).mock.calls).toEqual([
			['osmand', 5, { id: 4 }],
			['osmand', 6, { id: 4 }]
		]);
	});

	it('lets nobody keep a tile while the demo data is being written', async () => {
		const cacheControl = async () => {
			const r = await tile({
				...ev(true),
				params: { z: '10', x: '1', y: '2.mvt' },
				url: new URL('http://x/api/v1/mvt/10/1/2.mvt'),
				request: new Request('http://x')
			});
			return r.headers.get('Cache-Control');
		};
		const poll = async (job: string) => {
			vi.mocked(kmQuery).mockResolvedValue({
				rows: [{ devices: 4, status: job, pct: 9 }]
			} as never);
			await GET(ev(true));
		};
		query.mockResolvedValueOnce({ rows: [{ devices: false, removing: false }] });
		await POST(ev(true));
		expect(await cacheControl()).toBe('no-store');
		await poll('running');
		expect(await cacheControl()).toBe('no-store');
		await poll('done');
		expect(await cacheControl()).toBe('private, max-age=3600');
	});
});
