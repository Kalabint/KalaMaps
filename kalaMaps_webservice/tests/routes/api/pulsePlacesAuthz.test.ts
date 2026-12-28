import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/server/devices', () => ({
	getUserDeviceRefs: vi.fn(),
	getAllDeviceRefs: vi.fn()
}));
vi.mock('$lib/server/storage/pulse', () => ({ queryPulseNewGround: vi.fn() }));

import { getUserDeviceRefs, getAllDeviceRefs } from '$lib/server/devices';
import { queryPulseNewGround } from '$lib/server/storage/pulse';
import { GET } from '../../../src/routes/(protected)/api/pulse/places/+server';

const userRefs = vi.mocked(getUserDeviceRefs);
const allRefs = vi.mocked(getAllDeviceRefs);
const query = vi.mocked(queryPulseNewGround);

/* eslint-disable @typescript-eslint/no-explicit-any */
const call = (qs: string, user: { id: number; isAdmin: boolean }): Promise<Response> =>
	GET({ locals: { user }, url: new URL(`http://localhost/api/pulse/places?${qs}`) } as any) as any;

const status = async (p: Promise<Response>) => {
	try {
		return (await p).status;
	} catch (e) {
		return (e as { status: number }).status;
	}
};

beforeEach(() => {
	vi.resetAllMocks();
	userRefs.mockResolvedValue([{ serverId: 'srv', deviceId: 1 }]);
	allRefs.mockResolvedValue([
		{ serverId: 'srv', deviceId: 1 },
		{ serverId: 'srv', deviceId: 2 }
	]);
	query.mockResolvedValue({ ok: true } as any);
});

describe('GET /api/pulse/places authz', () => {
	it('answers for a granted device', async () => {
		const res = await call('device=srv:1&tz=UTC', { id: 5, isAdmin: false });
		expect(res.status).toBe(200);
		expect(query).toHaveBeenCalledWith('srv', 1, 'UTC', expect.any(String), 7);
	});
	it('403s an ungranted device without querying', async () => {
		expect(await status(call('device=srv:2', { id: 5, isAdmin: false }))).toBe(403);
		expect(query).not.toHaveBeenCalled();
	});
	it('403s a user with no grants at all', async () => {
		userRefs.mockResolvedValue([]);
		expect(await status(call('device=srv:1', { id: 5, isAdmin: false }))).toBe(403);
		expect(query).not.toHaveBeenCalled();
	});
	it('lets an admin read any device', async () => {
		expect(await status(call('device=srv:2', { id: 1, isAdmin: true }))).toBe(200);
		expect(query).toHaveBeenCalledWith('srv', 2, expect.any(String), expect.any(String), 7);
	});
	it('needs a device', async () => {
		expect(await status(call('tz=UTC', { id: 1, isAdmin: true }))).toBe(400);
	});
});

describe('GET /api/pulse/places days', () => {
	const ok = async (qs: string) => {
		await call(qs, { id: 1, isAdmin: true });
		return vi.mocked(query).mock.calls.at(-1)?.[4];
	};
	it('defaults to the 7-day window when absent', async () => {
		expect(await ok('device=srv:1&tz=UTC')).toBe(7);
	});
	it('passes the requested range through', async () => {
		expect(await ok('device=srv:1&tz=UTC&days=14')).toBe(14);
	});
	it('clamps like /api/pulse: over the cap and unparseable both settle inside it', async () => {
		expect(await ok('device=srv:1&tz=UTC&days=900')).toBe(31);
		expect(await ok('device=srv:1&tz=UTC&days=nonsense')).toBe(7);
		expect(await ok('device=srv:1&tz=UTC&days=-5')).toBe(1);
	});
});
