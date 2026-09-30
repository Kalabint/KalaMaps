import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// syncServerUsers reaches kalamaps_db only through kmQuery and Traccar only
// through fetch — mock both edges and assert the WIRING: the SQL shape of the
// provision upsert (the conflict path must never touch disabled/is_admin) and
// the per-user control flow (service-account exclusion, username-collision
// skip, non-fatal grant errors).
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn()
}));
// users.ts delegates the device upsert + allow grants to devices.ts — mock the
// boundary; the grant SQL itself is covered by devices.test.ts.
vi.mock('$lib/server/devices', () => ({
	importDevicesForUser: vi.fn()
}));
// Same for the prefs write; the Traccar->prefs mapping is covered by userPrefs.test.ts.
vi.mock('$lib/server/userPrefs', () => ({
	setUserPrefs: vi.fn()
}));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { importDevicesForUser } from '$lib/server/devices';
import { setUserPrefs } from '$lib/server/userPrefs';
import { syncServerUsers } from '../../../src/lib/server/users';

const kmQueryMock = vi.mocked(kmQuery);
const importMock = vi.mocked(importDevicesForUser);
const prefsMock = vi.mocked(setUserPrefs);

function flat(sql: string): string {
	return sql.replace(/\s+/g, ' ').trim();
}
function sqlOf(callIndex: number): string {
	return flat(kmQueryMock.mock.calls[callIndex][0] as string);
}
function paramsOf(callIndex: number): unknown {
	return kmQueryMock.mock.calls[callIndex][1];
}

function res(body: unknown, init: { status?: number; statusText?: string } = {}): Response {
	const status = init.status ?? 200;
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: init.statusText ?? (status === 200 ? 'OK' : ''),
		json: async () => body
	} as unknown as Response;
}

/** Routes fetch by path: /session, /users, /devices?userId=<id>. */
function stubTraccar(opts: {
	session?: Response;
	users: Response;
	devices?: Record<string, Response>;
}) {
	const fetchMock = vi.fn(async (url: string | URL) => {
		const u = String(url);
		if (u.endsWith('/session')) return opts.session ?? res({ id: 999 });
		if (u.endsWith('/users')) return opts.users;
		const m = u.match(/\/devices\?userId=(\d+)$/);
		if (m) return opts.devices?.[m[1]] ?? res([]);
		throw new Error(`Unexpected fetch: ${u}`);
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

beforeEach(() => {
	kmQueryMock.mockReset();
	importMock.mockReset();
	prefsMock.mockReset();
	kmQueryMock.mockResolvedValue({ rowCount: 1, rows: [{ id: '10', created: true }] } as never);
	importMock.mockResolvedValue(undefined as never);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('syncServerUsers (roster provisioning)', () => {
	it('provisions with disabled = !autoEnable and is_admin always false', async () => {
		stubTraccar({ users: res([{ id: 7, name: 'Bob', email: 'b@example.com' }]) });

		await syncServerUsers('srv1', 'http://t/api/', 'tok', 'https://idp', false);

		const sql = sqlOf(0);
		expect(sql).toContain(
			'INSERT INTO km_users (username, name, email, is_admin, disabled, oidc_issuer, oidc_sub)'
		);
		// approval mode (autoEnable=false): disabled=true; is_admin never mirrored
		expect(paramsOf(0)).toEqual([
			'traccar-7',
			'Bob',
			'b@example.com',
			false,
			true,
			'https://idp',
			'7'
		]);
	});

	it('autoEnable=true provisions enabled, is_admin still false', async () => {
		stubTraccar({ users: res([{ id: 7, name: 'Bob' }]) });

		await syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', true);

		const params = paramsOf(0) as unknown[];
		expect(params[3]).toBe(false); // is_admin
		expect(params[4]).toBe(false); // disabled
	});

	it('conflict path updates ONLY name and email — admin decisions stick', async () => {
		stubTraccar({ users: res([{ id: 7, name: 'Bob' }]) });

		await syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', false);

		const sql = sqlOf(0);
		expect(sql).toContain('ON CONFLICT (oidc_issuer, oidc_sub)');
		const doUpdate = sql.slice(sql.indexOf('DO UPDATE SET'), sql.indexOf('RETURNING'));
		expect(doUpdate).toContain('name = EXCLUDED.name');
		expect(doUpdate).toContain('email = EXCLUDED.email');
		expect(doUpdate).not.toContain('disabled');
		expect(doUpdate).not.toContain('is_admin');
	});

	it('403 on /users throws the admin-token message', async () => {
		stubTraccar({ users: res(null, { status: 403, statusText: 'Forbidden' }) });

		await expect(syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', false)).rejects.toThrow(
			/admin \(or a manager\) in Traccar/
		);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('username collision (23505) is counted and the loop continues', async () => {
		stubTraccar({ users: res([{ id: 1, name: 'A' }, { id: 2, name: 'B' }]) });
		// a DIFFERENT issuer already owns traccar-1 — unique violation on username
		kmQueryMock.mockRejectedValueOnce(
			Object.assign(new Error('duplicate key value violates unique constraint "km_users_username_key"'), {
				code: '23505',
				constraint: 'km_users_username_key'
			}) as never
		);

		const r = await syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', false);

		expect(r.users).toBe(2);
		expect(r.skippedUsername).toBe(1);
		expect(r.created).toBe(1);
		// the skipped user gets no grant import; the second user still does
		expect(importMock).toHaveBeenCalledTimes(1);
	});

	it('excludes the service token session account from provisioning', async () => {
		stubTraccar({
			session: res({ id: 42 }),
			users: res([{ id: 42, name: 'service' }, { id: 7, name: 'Bob' }])
		});

		const r = await syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', false);

		expect(r.users).toBe(1);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		expect((paramsOf(0) as unknown[])[6]).toBe('7'); // oidc_sub of the real user only
	});

	it('writes each provisioned user the prefs their roster entry carries', async () => {
		stubTraccar({
			users: res([
				{
					id: 7,
					name: 'Bob',
					latitude: 46.95,
					longitude: 7.45,
					zoom: 13,
					attributes: { deviceSecondary: 'model' }
				}
			])
		});

		await syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', false);

		expect(prefsMock).toHaveBeenCalledWith(10, {
			mapDefault: { latitude: 46.95, longitude: 7.45, zoom: 13 },
			deviceSecondary: 'model'
		});
	});

	it('imports grants per user; a failed device fetch counts a grantError without aborting', async () => {
		stubTraccar({
			users: res([{ id: 1, name: 'A' }, { id: 2, name: 'B' }]),
			devices: {
				'1': res([{ id: 11, name: 'Phone' }, { id: 12 }]),
				'2': res(null, { status: 500, statusText: 'Internal Server Error' })
			}
		});

		const r = await syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', false);

		expect(importMock).toHaveBeenCalledTimes(1);
		expect(importMock).toHaveBeenCalledWith('srv1', 10, [
			{ id: 11, name: 'Phone', uniqueId: undefined, lastUpdate: null },
			{ id: 12, name: 'Device 12', uniqueId: undefined, lastUpdate: null }
		]);
		expect(r.grants).toBe(2);
		expect(r.grantErrors).toBe(1);
		expect(r.users).toBe(2);
	});
});
