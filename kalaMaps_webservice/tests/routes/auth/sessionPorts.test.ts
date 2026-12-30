import { beforeEach, describe, expect, it, vi } from 'vitest';

// Two KalaMaps at one host name, on two ports, each with its own session table, and one
// browser cookie jar for both. The login action, the hook and the logout run for real.
const db = vi.hoisted(() => ({
	port: '',
	sessions: new Map<string, Set<string>>()
}));

vi.mock('$lib/server/storage/kalamapsDb', () => ({
	ensureSchema: vi.fn(),
	kmTransaction: vi.fn(),
	kmQuery: vi.fn(async (sql: string, params: unknown[]) => {
		const table = db.sessions.get(db.port) ?? new Set<string>();
		db.sessions.set(db.port, table);
		const user = { id: '7', username: 'u', name: 'U', email: '', is_admin: false, prefs: {} };
		let rows: unknown[] = [];
		if (sql.includes('INSERT INTO km_sessions')) {
			table.add(params[0] as string);
			return { rowCount: 1, rows };
		}
		if (sql.includes('DELETE FROM km_sessions s USING')) {
			const hit = (params[0] as string[]).filter((h) => table.delete(h));
			rows = hit.map((token_hash) => ({ ...user, token_hash }));
		} else if (sql.includes('DELETE FROM km_sessions WHERE token_hash')) {
			table.delete(params[0] as string);
		} else if (sql.includes('FROM km_sessions s')) {
			const hit = (params[0] as string[]).find((h) => table.has(h));
			rows = hit ? [{ ...user, token_hash: hit }] : [];
		}
		return { rowCount: rows.length, rows };
	})
}));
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
// The real sequence() needs SvelteKit's request store; only auth is under test.
vi.mock('@sveltejs/kit/hooks', () => ({ sequence: (...h: unknown[]) => h.at(-1) }));

import { handle } from '../../../src/hooks.server';
import { actions } from '../../../src/routes/+page.server';
import { POST as logout } from '../../../src/routes/auth/logout/+server';

let jar: Map<string, string>;
const cookies = {
	get: (n: string) => jar.get(n),
	getAll: () => [...jar].map(([name, value]) => ({ name, value })),
	set: (n: string, v: string) => (v === '' ? jar.delete(n) : jar.set(n, v)),
	delete: (n: string) => jar.delete(n)
};

function event(port: string, path: string, init?: RequestInit) {
	db.port = port;
	const url = new URL(`http://192.0.2.10:${port}${path}`);
	return {
		url,
		request: new Request(url, init),
		cookies,
		locals: {} as App.Locals,
		route: { id: path },
		getClientAddress: () => '192.0.2.50'
	};
}

async function login(port: string) {
	const e = event(port, '/', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: 'username=u&password=p'
	});
	await expect(actions.login(e as never)).rejects.toMatchObject({ status: 303 });
}

/** The status of an API call of that instance's page. */
async function call(port: string): Promise<number> {
	const e = event(port, '/api/devices');
	const res = await handle({ event: e as never, resolve: async () => new Response('ok') });
	return res.status;
}

const sessions = (port: string) => db.sessions.get(port)?.size ?? 0;

beforeEach(() => {
	jar = new Map();
	db.sessions.clear();
});

describe('two instances at one host name', () => {
	it('both stay logged in', async () => {
		await login('1001');
		await login('1002');
		expect([...jar.keys()]).toEqual(['km_session_1001', 'km_session_1002']);
		expect(await call('1001')).toBe(200);
		expect(await call('1002')).toBe(200);
	});

	it('a second login on one port replaces its session', async () => {
		await login('1001');
		const first = jar.get('km_session_1001');
		await login('1001');
		expect(jar.get('km_session_1001')).not.toBe(first);
		expect(sessions('1001')).toBe(1);
	});

	it('logout of one leaves the other', async () => {
		await login('1001');
		await login('1002');
		await expect(logout(event('1001', '/auth/logout') as never)).rejects.toMatchObject({
			status: 303
		});
		expect([...jar.keys()]).toEqual(['km_session_1002']);
		expect(sessions('1001')).toBe(0);
		expect(await call('1001')).toBe(401);
		expect(await call('1002')).toBe(200);
	});

	it("an ended session takes its own cookie, not the other instance's", async () => {
		await login('1001');
		await login('1002');
		db.sessions.get('1001')!.clear();
		expect(await call('1001')).toBe(401);
		expect([...jar.keys()]).toEqual(['km_session_1002']);
	});

	it("finds a session under another port's name, and logout removes that cookie", async () => {
		await login('1001');
		jar = new Map([['km_session_443', jar.get('km_session_1001')!]]);
		expect(await call('1001')).toBe(200);
		await expect(logout(event('1001', '/auth/logout') as never)).rejects.toMatchObject({
			status: 303
		});
		expect(jar.size).toBe(0);
		expect(sessions('1001')).toBe(0);
	});
});
