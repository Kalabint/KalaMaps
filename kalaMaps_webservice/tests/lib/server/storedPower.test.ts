import { describe, expect, it, vi } from 'vitest';

const kmQuery = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery }));

import { queryStoredPower } from '$lib/server/storage/lastFix';

describe('queryStoredPower', () => {
	it('gives each phone its newest value per attribute', async () => {
		const row = (device_id: string, key: string, value: unknown) => ({
			server_id: 'osmand',
			device_id,
			key,
			value,
			at: 5
		});
		kmQuery.mockResolvedValue({
			rows: [row('1', 'batteryLevel', 61), row('1', 'charge', false), row('2', 'power', 12)]
		});
		expect(await queryStoredPower()).toEqual([
			{
				serverId: 'osmand',
				deviceId: 1,
				values: { batteryLevel: { value: 61, at: 5 }, charge: { value: false, at: 5 } }
			},
			{ serverId: 'osmand', deviceId: 2, values: { power: { value: 12, at: 5 } } }
		]);
		expect(kmQuery.mock.calls[0][1]).toEqual([['batteryLevel', 'charge', 'power', 'ignition']]);
	});
});
