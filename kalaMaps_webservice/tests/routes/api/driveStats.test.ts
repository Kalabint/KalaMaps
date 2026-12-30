import { describe, it, expect, vi, beforeEach } from 'vitest';

const { queryWindowStats, requireDeviceParam } = vi.hoisted(() => ({
	queryWindowStats: vi.fn(),
	requireDeviceParam: vi.fn()
}));
vi.mock('$lib/server/storage/drives', () => ({ queryWindowStats }));
vi.mock('$lib/server/security/permissions', () => ({ requireDeviceParam }));

import { GET } from '../../../src/routes/(protected)/api/drives/stats/+server';

const get = (from: string, to: string) =>
	GET({ url: new URL(`http://km.test/api/drives/stats?from=${from}&to=${to}`) } as never);

beforeEach(() => {
	vi.clearAllMocks();
	requireDeviceParam.mockResolvedValue({ serverId: 'a1b2', deviceId: 30 });
});

describe('GET /api/drives/stats', () => {
	it('answers the totals of exactly the window, for the authorised device', async () => {
		queryWindowStats.mockResolvedValue({ distanceKm: 4 });
		const res = await get('2026-11-14T07:00:00Z', '2026-11-14T08:00:00Z');
		expect(await res.json()).toEqual({ stats: { distanceKm: 4 } });
		expect(queryWindowStats).toHaveBeenCalledWith(
			'a1b2',
			30,
			new Date('2026-11-14T07:00:00Z'),
			new Date('2026-11-14T08:00:00Z')
		);
	});

	it('reads nothing for a device the account may not see', async () => {
		requireDeviceParam.mockRejectedValue({ status: 403 });
		await expect(get('2026-11-14T07:00:00Z', '2026-11-14T08:00:00Z')).rejects.toMatchObject({
			status: 403
		});
		expect(queryWindowStats).not.toHaveBeenCalled();
	});

	it.each([
		['', ''],
		['2026-11-14T08:00:00Z', '2026-11-14T07:00:00Z'],
		['2026-11-01T00:00:00Z', '2026-11-14T00:00:00Z']
	])('400 for the window %s to %s', async (from, to) => {
		await expect(get(from, to)).rejects.toMatchObject({ status: 400 });
		expect(queryWindowStats).not.toHaveBeenCalled();
	});
});
