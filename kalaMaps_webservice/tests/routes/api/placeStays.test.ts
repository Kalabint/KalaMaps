import { describe, it, expect, vi, beforeEach } from 'vitest';

const { queryPlaceStays, requireDeviceParam } = vi.hoisted(() => ({
	queryPlaceStays: vi.fn(),
	requireDeviceParam: vi.fn()
}));
vi.mock('$lib/server/storage/placeStays', () => ({ queryPlaceStays }));
vi.mock('$lib/server/security/permissions', () => ({ requireDeviceParam }));

import { GET } from '../../../src/routes/(protected)/api/places/stays/+server';

const get = (query: string) =>
	GET({ url: new URL(`http://km.test/api/places/stays?${query}`) } as never);

beforeEach(() => {
	vi.clearAllMocks();
	requireDeviceParam.mockResolvedValue({ serverId: 'a1b2', deviceId: 30 });
});

describe('GET /api/places/stays', () => {
	it('reads exactly the range asked for', async () => {
		queryPlaceStays.mockResolvedValue([]);
		const res = await get('from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z');
		expect(await res.json()).toEqual({ stays: [] });
		expect(queryPlaceStays).toHaveBeenCalledWith(
			'a1b2',
			30,
			new Date('2026-01-01T00:00:00Z'),
			new Date('2026-02-01T00:00:00Z')
		);
	});

	it.each([
		'',
		'from=2026-01-01T00:00:00Z',
		'from=x&to=2026-02-01T00:00:00Z',
		'from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z'
	])('refuses "%s"', async (query) => {
		await expect(get(query)).rejects.toMatchObject({ status: 400 });
		expect(queryPlaceStays).not.toHaveBeenCalled();
	});
});
