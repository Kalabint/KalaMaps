import { describe, it, expect, vi, beforeEach } from 'vitest';

// The page load's edges: every module it reads from is mocked.
vi.mock('$lib/server/connections', () => ({
	listConnections: vi.fn(),
	duplicateServerPairs: vi.fn(),
	upsertConnection: vi.fn(),
	deleteConnection: vi.fn(),
	getDataSource: vi.fn(),
	userIssuer: vi.fn()
}));
vi.mock('$lib/server/devices', () => ({
	syncServerDevices: vi.fn(),
	setCoverage: vi.fn(),
	setProcessingFlag: vi.fn(),
	countPhones: vi.fn()
}));
vi.mock('$lib/server/users', () => ({ syncServerUsers: vi.fn() }));
vi.mock('$lib/server/config', () => ({ getOidcDiscovery: vi.fn() }));
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn() }));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/osmand', () => ({ autoRegister: vi.fn(), serverId: vi.fn() }));
vi.mock('$lib/server/traccarToken', () => ({ probeTraccar: vi.fn(), testTraccarToken: vi.fn() }));

import {
	listConnections,
	duplicateServerPairs,
	upsertConnection,
	getDataSource,
	userIssuer
} from '$lib/server/connections';
import { syncServerUsers } from '$lib/server/users';
import { getOidcDiscovery } from '$lib/server/config';
import { countPhones, syncServerDevices } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { autoRegister, serverId } from '$lib/server/osmand';
import { actions, load } from '../../../src/routes/(protected)/settings/connections/+page.server';

const QR = { accuracy: 'high', interval: 5 };

beforeEach(() => {
	vi.mocked(listConnections).mockResolvedValue([]);
	vi.mocked(duplicateServerPairs).mockResolvedValue([]);
	vi.mocked(autoRegister).mockResolvedValue(false);
	vi.mocked(serverId).mockReturnValue('osmand');
	vi.mocked(countPhones).mockReset().mockResolvedValue(1);
	vi.mocked(getEffectiveSetting).mockReset().mockResolvedValue(QR);
});

describe('/settings/connections load', () => {
	it('carries the number of phones and the saved QR settings', async () => {
		const data = (await load({ locals: { user: { isAdmin: true } } } as never)) as Record<string, unknown>;
		expect(data.phoneCount).toBe(1);
		expect(countPhones).toHaveBeenCalledOnce();
		expect(data.qrParams).toEqual(QR);
		expect(getEffectiveSetting).toHaveBeenCalledWith('osmand.qr_params');
		expect(data.autoRegister).toBe(false);
	});

	it('is admin only: a non-admin reads nothing', async () => {
		await expect(load({ locals: { user: { isAdmin: false } } } as never)).rejects.toMatchObject({ status: 403 });
		expect(countPhones).not.toHaveBeenCalled();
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

describe('/settings/connections sync', () => {
	it('copies the users of a connection that names no issuer under its own key', async () => {
		const ds = { serverId: 'abc', apiUrl: 'http://t/api', serviceToken: 'tok', oidcIssuer: null };
		vi.mocked(getDataSource).mockResolvedValue({ ...ds, enabled: true });
		vi.mocked(syncServerDevices).mockResolvedValue({ total: 0, created: [] });
		vi.mocked(userIssuer).mockResolvedValue('http://t/api/oidc');
		vi.mocked(syncServerUsers).mockResolvedValue({
			users: 1,
			created: 1,
			skippedUsername: 0,
			takenUsernames: [],
			grants: 0,
			grantErrors: 0
		});
		const body = new FormData();
		body.set('serverId', 'abc');
		const r = await actions.sync({
			request: new Request('http://localhost/', { method: 'POST', body }),
			locals: { user: { isAdmin: true } }
		} as never);
		// no options: the Sync is not the add-only round
		expect(syncServerUsers).toHaveBeenCalledWith('abc', 'http://t/api', 'tok', 'http://t/api/oidc', false);
		expect(r).toMatchObject({ synced: true, users: 1, usersCreated: 1, pendingApproval: true });
	});
});
