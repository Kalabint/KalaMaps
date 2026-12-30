import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/shared/relayDb', () => ({
	resolveTraccarRelay: vi.fn(async () => null),
	resolveSoleTraccarRelay: vi.fn(async () => null),
	allowedDeviceIds: vi.fn(async (_s: string, _u: number, admin: boolean) =>
		admin ? null : new Set([2])
	)
}));
vi.mock('$lib/server/storage/lastFix', () => ({
	queryStoredPower: vi.fn(async () => [
		{ serverId: 'osmand', deviceId: 1, values: {} },
		{ serverId: 'osmand', deviceId: 2, values: {} }
	])
}));

import { GET } from '../../../src/routes/(protected)/api/devices/details/+server';

const phones = async (isAdmin: boolean) => {
	const res = await GET({ locals: { user: { id: 7, isAdmin } } } as never);
	return (await res.json()).phones.map((p: { deviceId: number }) => p.deviceId);
};

describe('GET /api/devices/details: phones', () => {
	it('gives the stored readouts of the phones the viewer may see, also without Traccar', async () => {
		expect(await phones(true)).toEqual([1, 2]);
		expect(await phones(false)).toEqual([2]);
	});
});
