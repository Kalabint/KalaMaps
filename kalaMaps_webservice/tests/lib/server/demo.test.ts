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

	it('adds four import devices, each with a file for the loader to make and load', async () => {
		query.mockResolvedValueOnce({ rows: [{ devices: false, removing: false }] });
		let id = 0;
		vi.mocked(insertDevice).mockImplementation(async () => ++id);
		expect(await status(POST(ev(true)))).toBe(201);
		const added = vi.mocked(insertDevice).mock.calls;
		expect(added.map((c) => c[6])).toEqual(['import', 'import', 'import', 'import']);
		expect(added.every((c) => isDemoId(c[2]) && c[5] === null)).toBe(true);
		const files = query.mock.calls.slice(1);
		// the shortest file first, each for its own device
		expect(files.map((c) => c[1])).toEqual([
			['osmand', 4, 'retired.gpx', 4],
			['osmand', 3, 'apprentice.gpx', 4],
			['osmand', 2, 'office40.gpx', 4],
			['osmand', 1, 'early.gpx', 4]
		]);
		expect(files[0][0]).toContain("'demo', 'go'");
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
