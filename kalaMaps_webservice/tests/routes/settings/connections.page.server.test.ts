import { describe, it, expect, vi, beforeEach } from 'vitest';

// The page load's edges: every module it reads from is mocked.
vi.mock('$lib/server/connections', () => ({
	listConnections: vi.fn(),
	duplicateServerPairs: vi.fn(),
	upsertConnection: vi.fn(),
	deleteConnection: vi.fn(),
	getDataSource: vi.fn()
}));
vi.mock('$lib/server/devices', () => ({
	syncServerDevices: vi.fn(),
	setCoverage: vi.fn(),
	setProcessingFlag: vi.fn(),
	listPhones: vi.fn()
}));
vi.mock('$lib/server/users', () => ({ syncServerUsers: vi.fn() }));
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn() }));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/osmand', () => ({ autoRegister: vi.fn(), serverId: vi.fn() }));
vi.mock('$lib/server/traccarToken', () => ({ probeTraccar: vi.fn(), testTraccarToken: vi.fn() }));

import { listConnections, duplicateServerPairs } from '$lib/server/connections';
import { listPhones } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { autoRegister, serverId } from '$lib/server/osmand';
import { load } from '../../../src/routes/(protected)/settings/connections/+page.server';

const PHONE = { serverId: 'osmand', id: 3, name: 'Kala phone', disabled: false, lastFixtime: null, uniqueId: 'kp1' };
const QR = { accuracy: 'high', interval: 5 };

beforeEach(() => {
	vi.mocked(listConnections).mockResolvedValue([]);
	vi.mocked(duplicateServerPairs).mockResolvedValue([]);
	vi.mocked(autoRegister).mockResolvedValue(false);
	vi.mocked(serverId).mockReturnValue('osmand');
	vi.mocked(listPhones).mockReset().mockResolvedValue([PHONE]);
	vi.mocked(getEffectiveSetting).mockReset().mockResolvedValue(QR);
});

describe('/settings/connections load', () => {
	it('carries the phone list and the saved QR settings', async () => {
		const data = (await load({ locals: { user: { isAdmin: true } } } as never)) as Record<string, unknown>;
		expect(data.phones).toEqual([PHONE]);
		expect(listPhones).toHaveBeenCalledOnce();
		expect(data.qrParams).toEqual(QR);
		expect(getEffectiveSetting).toHaveBeenCalledWith('osmand.qr_params');
		expect(data.autoRegister).toBe(false);
	});

	it('is admin only: a non-admin reads nothing', async () => {
		await expect(load({ locals: { user: { isAdmin: false } } } as never)).rejects.toMatchObject({ status: 403 });
		expect(listPhones).not.toHaveBeenCalled();
	});
});
