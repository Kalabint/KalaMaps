import { beforeEach, describe, expect, it, vi } from 'vitest';

// The route, the hook, the login and the logout run for real, over a database that only
// keeps what it is asked to.
const env = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock('$env/dynamic/private', () => ({ env }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	ensureSchema: vi.fn(),
	kmTransaction: vi.fn(),
	kmQuery: vi.fn()
}));
vi.mock('$lib/shared/pushBus', () => ({ publishListChange: vi.fn() }));
vi.mock('$lib/server/users', () => ({
	getUserForLogin: vi.fn(async () => ({ id: 7, passwordHash: 'h' }))
}));
vi.mock('$lib/server/security/password', () => ({
	verifyPassword: vi.fn(async () => true),
	needsRehash: () => false,
	hashPassword: vi.fn()
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/devicePoller', () => ({ startDevicePoller: vi.fn() }));
vi.mock('$lib/server/demoTaxi', () => ({ startDemoTaxi: vi.fn() }));
vi.mock('$lib/server/driveRules', () => ({ loadDriveRules: vi.fn() }));
vi.mock('@sveltejs/kit/hooks', () => ({ sequence: (...h: unknown[]) => h.at(-1) }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { publishListChange } from '$lib/shared/pushBus';
import { handle } from '../../../src/hooks.server';
import { PUT } from '../../../src/routes/(protected)/api/user/prefs/+server';
import { actions } from '../../../src/routes/+page.server';
import { POST as logout } from '../../../src/routes/auth/logout/+server';

let username: string;
const account = { theme: 'auto', mapLook: 'dark' };

beforeEach(() => {
	username = 'visitor';
	env.KM_SHARED_ACCOUNT = 'visitor';
	vi.mocked(publishListChange).mockClear();
	vi.mocked(kmQuery)
		.mockReset()
		.mockImplementation((async (sql: string, params: unknown[]) => {
			const row = { id: '7', username, name: '', email: '', is_admin: false, prefs: account };
			if (sql.includes('FROM km_sessions s') && sql.startsWith('SELECT'))
				return { rowCount: 1, rows: [{ ...row, token_hash: (params[0] as string[])[0] }] };
			if (sql.startsWith('UPDATE km_users SET prefs'))
				return { rowCount: 1, rows: [{ prefs: JSON.parse(params[1] as string) }] };
			return { rowCount: 1, rows: [] };
		}) as never);
});

const writes = () =>
	vi.mocked(kmQuery).mock.calls.filter(([sql]) => sql.startsWith('UPDATE km_users'));

function browser() {
	const jar = new Map([['km_session', 'token']]);
	const set: Record<string, unknown> = {};
	const cookies = {
		get: (n: string) => jar.get(n),
		getAll: () => [...jar].map(([name, value]) => ({ name, value })),
		set: (n: string, v: string, o: unknown) => {
			set[n] = o;
			if (v === '') jar.delete(n);
			else jar.set(n, v);
		},
		delete: (n: string) => jar.delete(n)
	};
	const event = (path: string, init?: RequestInit) => {
		const url = new URL(`http://192.0.2.10${path}`);
		return {
			url,
			request: new Request(url, init),
			cookies,
			locals: {} as App.Locals,
			route: { id: path },
			getClientAddress: () => '192.0.2.50'
		};
	};
	/** Through the hook, as a request of this browser. */
	const request = async (path: string, init?: RequestInit) => {
		const e = event(path, init);
		let prefs: App.Locals['user'];
		const res = await handle({
			event: e as never,
			resolve: async () => {
				prefs = e.locals.user;
				return init?.method === 'PUT' ? PUT(e as never) : new Response('ok');
			}
		});
		return { res, user: prefs! };
	};
	const put = async (patch: unknown) =>
		(await request('/api/user/prefs', { method: 'PUT', body: JSON.stringify(patch) })).res.json();
	const seen = async () => (await request('/api/devices')).user.prefs;
	return { jar, set, event, put, seen };
}

describe('the preferences of a shared account', () => {
	it('stay in the browser, over the account, and no row is written', async () => {
		const a = browser();
		await a.put({ theme: 'bright' });
		const answer = await a.put({ deviceLooks: { 'osmand:1': { hidden: true } } });
		expect(answer).toMatchObject({ theme: 'bright', mapLook: 'dark' });
		expect(await a.seen()).toMatchObject({
			theme: 'bright',
			mapLook: 'dark',
			deviceLooks: { 'osmand:1': { hidden: true } }
		});
		expect(a.set.km_prefs).toMatchObject({
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: false
		});
		expect(writes()).toEqual([]);
		expect(publishListChange).not.toHaveBeenCalled();
	});

	it('are not seen by another browser', async () => {
		const a = browser();
		await a.put({ theme: 'bright' });
		expect((await browser().seen()).theme).toBe('auto');
	});

	it('drop what a cookie from outside gets wrong', async () => {
		const a = browser();
		for (const value of ['%%%', Buffer.from('null').toString('base64url')]) {
			a.jar.set('km_prefs', value);
			expect(await a.seen()).toMatchObject(account);
		}
		a.jar.set(
			'km_prefs',
			Buffer.from('{"theme":"<b>","mapLook":"bright","x":1}').toString('base64url')
		);
		const prefs = await a.seen();
		expect(prefs).toMatchObject({ theme: 'auto', mapLook: 'bright' });
		expect(prefs).not.toHaveProperty('x');
	});

	it('refuses a patch the cookie cannot hold and keeps what it had', async () => {
		const a = browser();
		await a.put({ theme: 'bright' });
		const before = a.jar.get('km_prefs');
		const items = 'a'.repeat(1900);
		const deviceLooks = {
			'osmand:1': { positionItems: items },
			'osmand:2': { positionItems: items }
		};
		await expect(a.put({ deviceLooks })).rejects.toMatchObject({ status: 413 });
		expect(a.jar.get('km_prefs')).toBe(before);
	});

	it('go to the database for any other account', async () => {
		username = 'other';
		const a = browser();
		await a.put({ theme: 'bright' });
		expect(writes()).toHaveLength(1);
		expect(a.jar.has('km_prefs')).toBe(false);
	});

	it('go to the database when no account is named', async () => {
		env.KM_SHARED_ACCOUNT = undefined;
		await browser().put({ theme: 'bright' });
		expect(writes()).toHaveLength(1);
	});

	it('are cleared by signing in and by signing out', async () => {
		const a = browser();
		await a.put({ theme: 'bright' });
		const login = a.event('/', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: 'username=visitor&password=p'
		});
		await expect(actions.login(login as never)).rejects.toMatchObject({ status: 303 });
		expect(a.jar.has('km_prefs')).toBe(false);

		await a.put({ theme: 'bright' });
		const out = a.event('/auth/logout', { method: 'POST' });
		await expect(logout(out as never)).rejects.toMatchObject({ status: 303 });
		expect(a.jar.has('km_prefs')).toBe(false);
	});
});
