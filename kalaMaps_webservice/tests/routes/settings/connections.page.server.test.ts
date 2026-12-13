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
vi.mock('$lib/server/config', () => ({ getOidcDiscovery: vi.fn() }));
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn() }));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/osmand', () => ({ autoRegister: vi.fn(), serverId: vi.fn() }));
vi.mock('$lib/server/traccarToken', () => ({ probeTraccar: vi.fn(), testTraccarToken: vi.fn() }));

import { listConnections, duplicateServerPairs, upsertConnection } from '$lib/server/connections';
import { getOidcDiscovery } from '$lib/server/config';
import { listPhones } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { autoRegister, serverId } from '$lib/server/osmand';
import { actions, load } from '../../../src/routes/(protected)/settings/connections/+page.server';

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

describe('/settings/connections save', () => {
	const ISSUER = 'https://traccar.example/api/oidc';
	const save = (fields: Record<string, string>) => {
		const body = new FormData();
		for (const [k, v] of Object.entries({ serverId: 'abc', ...fields })) body.set(k, v);
		return actions.save({
			request: new Request('http://localhost/', { method: 'POST', body }),
			locals: { user: { isAdmin: true } }
		} as never);
	};

	beforeEach(() => {
		vi.mocked(upsertConnection).mockReset();
		vi.mocked(getOidcDiscovery).mockReset();
	});

	it('checks discovery at the internal base and reports no error when it passes', async () => {
		const r = await save({ oidcIssuer: ISSUER, internalBase: 'http://traccar:8082', oidcEnabled: 'on' });
		expect(getOidcDiscovery).toHaveBeenCalledWith('http://traccar:8082', ISSUER);
		expect(r).toEqual({ saved: 'abc', oidcError: null });
	});

	it('saves and reports a refused discovery document', async () => {
		vi.mocked(getOidcDiscovery).mockRejectedValue(new Error('issuer differs'));
		const r = await save({ oidcIssuer: ISSUER, oidcEnabled: 'on' });
		expect(getOidcDiscovery).toHaveBeenCalledWith(ISSUER, ISSUER);
		expect(upsertConnection).toHaveBeenCalledOnce();
		expect(r).toEqual({ saved: 'abc', oidcError: 'issuer differs' });
	});

	it('does not check a connection whose login is off', async () => {
		await save({ oidcIssuer: ISSUER });
		expect(getOidcDiscovery).not.toHaveBeenCalled();
	});
});
