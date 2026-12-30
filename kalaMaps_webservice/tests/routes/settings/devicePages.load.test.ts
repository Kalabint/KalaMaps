import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/devices', () => ({
	listDevicePolicies: vi.fn(),
	listDeletedMarkers: vi.fn(),
	serverNames: vi.fn(async () => ({ tc: 'Home' }))
}));
vi.mock('$lib/server/settings', () => ({
	getEffectiveSetting: vi.fn(async (key: string) =>
		key === 'osmand.qr_params' ? { interval: 60 } : key === 'fuposta.opt_in_allowed' ? true : 90
	)
}));

import { listDeletedMarkers, listDevicePolicies } from '$lib/server/devices';
import { load as list } from '../../../src/routes/(protected)/settings/devices/+page.server';
import { load as stored } from '../../../src/routes/(protected)/settings/data/+page.server';

const DEVICE = {
	serverId: 'tc',
	id: 3,
	name: 'Car',
	uniqueId: 'car-3',
	source: 'traccar',
	lastFixtime: null,
	dismissable: false,
	disabled: false,
	h3: true,
	coverage: 'all',
	coverageDays: null
};
const event = (isAdmin: boolean) =>
	({
		locals: {
			user: { id: 9, isAdmin, prefs: { deviceLooks: { 'tc:3': {} }, mainDevice: 'tc:3' } }
		}
	}) as never;

beforeEach(() => {
	vi.mocked(listDevicePolicies).mockReset().mockResolvedValue([DEVICE] as never);
	vi.mocked(listDeletedMarkers).mockReset().mockResolvedValue([{ deviceId: 4 }] as never);
});

describe('/settings/devices load', () => {
	it.each([
		[true, null],
		[false, 9]
	])('admin %s reads the devices of %s, without what is stored of them', async (admin, who) => {
		const data = await list(event(admin));
		expect(listDevicePolicies).toHaveBeenCalledWith(who);
		expect(listDeletedMarkers).not.toHaveBeenCalled();
		expect(Object.keys(data.devices[0]).sort()).toEqual(
			[
				'category',
				'dismissable',
				'id',
				'lastFixtime',
				'name',
				'serverId',
				'source',
				'uniqueId'
			].sort()
		);
		expect(data).toMatchObject({ isAdmin: admin, mainDevice: 'tc:3' });
		expect(data.qrParams).toEqual(admin ? { interval: 60 } : undefined);
	});
});

describe('/settings/data load', () => {
	it('gives an admin every device and the deleted ones', async () => {
		const data = await stored(event(true));
		expect(listDevicePolicies).toHaveBeenCalledWith(null);
		expect(data).toMatchObject({ windowDays: 90, optInAllowed: { h3: true } });
		expect(data.devices[0]).toMatchObject({ coverage: 'all', h3: true });
		expect(data.deleted).toHaveLength(1);
	});

	it('gives a user their own devices and no deleted ones', async () => {
		const data = await stored(event(false));
		expect(listDevicePolicies).toHaveBeenCalledWith(9);
		expect(listDeletedMarkers).not.toHaveBeenCalled();
		expect(data.deleted).toEqual([]);
	});
});
