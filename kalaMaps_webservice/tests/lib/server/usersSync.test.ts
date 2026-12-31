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
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { importDevicesForUser } from '$lib/server/devices';
import { setUserPrefs } from '$lib/server/userPrefs';
import { audit } from '$lib/server/security/audit';
import { deleteUser, syncServerUsers, upsertOidcUser } from '../../../src/lib/server/users';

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

/** Routes fetch by path: /session?token=, /users, /devices?userId=<id>. */
function stubTraccar(opts: {
	session?: Response;
	users: Response;
	devices?: Record<string, Response>;
}) {
	const fetchMock = vi.fn(async (url: string | URL) => {
		const u = String(url);
		// as Traccar answers: a user only for the token in the address
		if (u.endsWith('/session')) return res(null, { status: 404 });
		if (u.includes('/session?token=')) return opts.session ?? res({ id: 999 });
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
	vi.mocked(audit).mockReset();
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
			'7',
			false // the Sync is not held back by a deleted-account marker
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
		expect(r.takenUsernames).toEqual(['traccar-1']);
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
			{ id: 11, name: 'Phone' },
			{ id: 12 }
		]);
		expect(r.grants).toBe(2);
		expect(r.grantErrors).toBe(1);
		expect(r.users).toBe(2);
	});
});

/** A km_users that holds `existing` accounts and local logins, and marks on `deleted`. */
function stubDb(state: { existing?: string[]; localEmails?: string[]; deleted?: string[] }) {
	kmQueryMock.mockImplementation((async (text: string, params: unknown[]) => {
		const sql = flat(text);
		if (sql.startsWith('SELECT oidc_sub, email')) {
			return {
				rows: [
					...(state.existing ?? []).map((sub) => ({ oidc_sub: sub, email: '' })),
					...(state.localEmails ?? []).map((email) => ({ oidc_sub: null, email })),
					...(state.deleted ?? []).map((sub) => ({ oidc_sub: sub, email: '', deleted: true }))
				]
			};
		}
		if (sql.startsWith('INSERT INTO km_users')) {
			const sub = params[6] as string;
			const held = state.existing?.includes(sub);
			if (params[7] && state.deleted?.includes(sub)) return { rows: [] };
			return { rows: [{ id: `1${sub}`, created: !held, disabled: params[4] }] };
		}
		return { rows: [] };
	}) as never);
}

const inserts = () =>
	kmQueryMock.mock.calls
		.filter((c) => flat(c[0] as string).startsWith('INSERT INTO km_users'))
		.map((c) => c[1] as unknown[]);
const lifted = () =>
	kmQueryMock.mock.calls
		.filter((c) => flat(c[0] as string).startsWith('DELETE FROM km_deleted_users'))
		.map((c) => c[1]);

const sync = (addOnly: boolean, autoEnable = false) =>
	syncServerUsers('srv1', 'http://t/api', 'tok', 'https://idp', autoEnable, { addOnly });

describe('who is added', () => {
	it('leaves out temporary accounts in both ways', async () => {
		for (const addOnly of [false, true]) {
			kmQueryMock.mockReset();
			stubDb({});
			stubTraccar({ users: res([{ id: 3, temporary: true }, { id: 7 }]) });
			expect((await sync(addOnly)).users).toBe(1);
			expect(inserts().map((p) => p[6])).toEqual(['7']);
		}
	});

	it('brings an account disabled or expired in Traccar disabled, also with auto-enable', async () => {
		stubDb({});
		stubTraccar({
			users: res([
				{ id: 1, disabled: true },
				{ id: 2, expirationTime: '2000-01-01T00:00:00.000+00:00' },
				{ id: 3, expirationTime: '2999-01-01T00:00:00.000+00:00' }
			])
		});
		await sync(true, true);
		expect(inserts().map((p) => p[4])).toEqual([true, true, false]);
	});

	it('audits each new account once, without name or email', async () => {
		stubDb({ existing: ['1'] });
		stubTraccar({ users: res([{ id: 1 }, { id: 2, name: 'B', email: 'b@example.com' }]) });
		await sync(false);
		expect(audit).toHaveBeenCalledExactlyOnceWith(
			{ id: 12, username: 'traccar-2' },
			'oidc-provision',
			'user:12',
			{ pending: true, by: 'sync' }
		);
	});
});

describe('the automatic round', () => {
	const roster = () =>
		stubTraccar({
			users: res([
				{ id: 1, email: 'here@example.com', zoom: 4 },
				{ id: 2, email: 'Local@Example.com' },
				{ id: 3, latitude: 1, longitude: 2, zoom: 4 }
			]),
			devices: { '3': res([{ id: 30 }]) }
		});

	it('gives devices and settings to new accounts only', async () => {
		stubDb({ existing: ['1'], localEmails: ['local@example.com'] });
		const fetchMock = roster();
		const r = await sync(true);
		expect(r.created).toBe(1);
		// the known account is refreshed, the local person's is not added
		expect(inserts().map((p) => p[6])).toEqual(['1', '3']);
		expect(prefsMock.mock.calls.map((c) => c[0])).toEqual([13]);
		expect(importMock).toHaveBeenCalledExactlyOnceWith('srv1', 13, [{ id: 30 }]);
		expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('userId'))).toEqual(
			['http://t/api/devices?userId=3']
		);
	});

	it('adds a person only once Traccar has told their devices', async () => {
		stubDb({});
		stubTraccar({
			users: res([{ id: 1 }, { id: 2 }]),
			devices: { '1': res(null, { status: 500 }) }
		});
		const r = await sync(true);
		expect(inserts().map((p) => p[6])).toEqual(['2']);
		expect(r).toMatchObject({ created: 1, grantErrors: 1 });
	});

	it('gives the others their turn when the writes of one fail', async () => {
		stubDb({});
		stubTraccar({ users: res([{ id: 1 }, { id: 2 }]) });
		importMock.mockRejectedValueOnce(new Error('db'));
		prefsMock.mockRejectedValueOnce(new Error('db'));
		const r = await sync(true);
		expect(r).toMatchObject({ created: 2, grantErrors: 1 });
		expect(prefsMock).toHaveBeenCalledTimes(2);
		expect(importMock).toHaveBeenCalledTimes(2);
	});

	it('takes the account from the token itself, else asks with the token', async () => {
		// [signature length][signature][JSON], as Traccar issues them
		const issued = Buffer.concat([Buffer.from([1, 7]), Buffer.from('{"u":42}')]).toString(
			'base64url'
		);
		stubDb({});
		const fetchMock = stubTraccar({ users: res([{ id: 42 }, { id: 7 }]) });
		await syncServerUsers('srv1', 'http://t/api', issued, 'https://idp', false, { addOnly: true });
		expect(inserts().map((p) => p[6])).toEqual(['7']);
		expect(fetchMock.mock.calls.map((c) => String(c[0])).join()).not.toContain('/session');

		// the static service account: an id of its own and no row in /users
		kmQueryMock.mockClear();
		stubTraccar({ session: res({ id: 2147483647 }), users: res([{ id: 7 }]) });
		expect((await sync(true)).created).toBe(1);
	});

	it('adds nobody when Traccar does not say whose token it is; the Sync goes on', async () => {
		stubDb({});
		const stub = () => stubTraccar({ session: res({}), users: res([{ id: 1 }]) });
		stub();
		await expect(sync(true)).rejects.toThrow('Traccar did not say whose token this is.');
		expect(inserts()).toEqual([]);
		stub();
		expect((await sync(false)).created).toBe(1);
	});

	it('does not add a deleted account, and lifts no marker', async () => {
		stubDb({ deleted: ['3'] });
		const fetchMock = roster();
		const r = await sync(true);
		expect(r.created).toBe(2);
		expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain(
			'http://t/api/devices?userId=3'
		);
		expect(importMock).not.toHaveBeenCalledWith('srv1', 13, expect.anything());
		expect(lifted()).toEqual([]);
	});

	it('the Sync brings a deleted or a local person back and lifts the marker', async () => {
		stubDb({ deleted: ['3'], localEmails: ['local@example.com'] });
		roster();
		expect((await sync(false)).created).toBe(3);
		expect(lifted()).toContainEqual(['https://idp', '3']);
	});
});

describe('the deleted-account marker', () => {
	it('is written with the delete, naming the administrator', async () => {
		await deleteUser(5, 1);
		const [sql, params] = [sqlOf(0), paramsOf(0)];
		expect(sql).toContain('DELETE FROM km_users WHERE id = $1 RETURNING oidc_issuer, oidc_sub');
		expect(sql).toContain('INSERT INTO km_deleted_users (oidc_issuer, oidc_sub, deleted_by)');
		expect(sql).toContain('oidc_sub IS NOT NULL');
		expect(params).toEqual([5, 1]);
	});

	it('is lifted by a sign-in that makes the account again', async () => {
		kmQueryMock.mockResolvedValue({ rows: [{ n: 2, id: '9', created: true }] } as never);
		await upsertOidcUser({ issuer: 'https://idp', sub: '5', name: '', email: '' }, false);
		expect(lifted()).toEqual([['https://idp', '5']]);
	});
});
