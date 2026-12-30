import { describe, it, expect, vi, beforeEach } from 'vitest';

// Who may load the demo data, when it is refused, and what it asks of the loader. The
// database and the device functions are mocked edges.
const query = vi.fn();
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn((fn) => fn({ query }))
}));
vi.mock('$lib/server/osmand', () => ({
	insertDevice: vi.fn(),
	registerLock: vi.fn(),
	serverId: () => 'osmand'
}));
vi.mock('$lib/server/devices', () => ({
	deleteDevice: vi.fn(),
	getAllDeviceRefs: vi.fn(),
	getUserDeviceRefs: vi.fn()
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { DELETE, GET, POST } from '../../../src/routes/(protected)/api/demo/+server';
import { insertDevice } from '$lib/server/osmand';
import { deleteDevice } from '$lib/server/devices';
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

	it('adds four import devices and one job for the loader to write their history', async () => {
		query.mockResolvedValueOnce({ rows: [{ devices: false, removing: false }] });
		let id = 0;
		vi.mocked(insertDevice).mockImplementation(async () => ++id);
		expect(await status(POST(ev(true)))).toBe(201);
		const added = vi.mocked(insertDevice).mock.calls;
		expect(added.map((c) => c[6])).toEqual(['import', 'import', 'import', 'import']);
		expect(added.every((c) => isDemoId(c[2]) && c[5] === null)).toBe(true);
		expect(query).toHaveBeenCalledTimes(2);
		const [sql, [params, user]] = query.mock.calls[1];
		expect(sql).toContain("'loader.demo'");
		expect(user).toBe(4);
		// not device_ids, by which a deleted device cancels a job
		expect(JSON.parse(params)).toEqual({
			server_id: 'osmand',
			demo_devices: [1, 2, 3, 4],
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
		expect(vi.mocked(deleteDevice).mock.calls).toEqual([
			['osmand', 5, { id: 4 }],
			['osmand', 6, { id: 4 }]
		]);
	});
});
