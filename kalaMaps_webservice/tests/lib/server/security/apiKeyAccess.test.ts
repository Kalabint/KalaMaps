/**
 * What an access key can reach: the hook, run over every route of the app and every
 * method. Only api/catalog.ts opens anything.
 */
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({
	ensureSchema: vi.fn(),
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn(),
	kmTransaction: vi.fn()
}));
vi.mock('$lib/server/devicePoller', () => ({ startDevicePoller: vi.fn(), DEVICE_POLL_S: 30 }));
vi.mock('$lib/server/demoTaxi', () => ({ startDemoTaxi: vi.fn() }));
// The real sequence() needs SvelteKit's request store; only auth decides access.
vi.mock('@sveltejs/kit/hooks', () => ({ sequence: (...h: unknown[]) => h.at(-1) }));

import { kmQuery, kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { handle } from '../../../../src/hooks.server';
import { ENDPOINTS, MCP_ROUTE } from '$lib/server/api/catalog';
import { urlPath } from '$lib/server/api/openapi';
import { BAD_PER_MIN, KEY_PER_MIN } from '$lib/server/security/apiKeyAuth';
import { _resetForTests } from '$lib/server/security/rateLimiter';

const GOOD = 'kmk_' + 'g'.repeat(43);
const WRONG = 'kmk_' + 'w'.repeat(43);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

let isAdmin = false;
/** The account: its key and a session cookie "session", with no grant beyond device a:1. */
function database() {
	const user = () => ({ id: '7', username: 'u', name: '', email: '', is_admin: isAdmin });
	vi.mocked(kmQuery).mockImplementation((async (sql: string, params: unknown[] = []) => {
		if (sql.includes('FROM km_api_keys k')) {
			const rows =
				params[0] === sha(GOOD) ? [{ ...user(), key_id: '4', last_used_at: new Date() }] : [];
			return { rows, rowCount: rows.length };
		}
		if (sql.includes('FROM km_sessions')) return { rows: [user()], rowCount: 1 };
		if (sql.includes('FROM km_device_access WHERE user_id = $1 AND server_id')) {
			const rowCount = params[1] === 'a' && params[2] === 1 ? 1 : 0;
			return { rows: [], rowCount };
		}
		if (sql.includes('EXCEPT')) return { rows: [{ server_id: 'a', device_id: '1' }] };
		if (sql.includes('FROM km_devices')) {
			return {
				rows: [
					{
						server_id: 'a',
						device_id: '1',
						name: 'One',
						disabled: false,
						unique_id: 'secret-id',
						last_fixtime: null,
						category: 'van',
						model: 'Tracker',
						phone: 'secret-phone',
						contact: 'secret-contact',
						note: 'secret-note',
						edited: ['phone']
					}
				]
			};
		}
		return { rows: [], rowCount: 0 };
	}) as never);
}

interface Call {
	method?: string;
	path: string;
	/** Route id; derived from nothing, so a test names it. */
	route?: string | null;
	params?: Record<string, string>;
	key?: string;
	cookie?: string;
	sub?: boolean;
	ip?: string;
}

async function send({
	method = 'GET',
	path: url,
	route = null,
	params = {},
	key,
	cookie,
	sub = false,
	ip = '192.0.2.50'
}: Call) {
	const full = new URL(`http://192.0.2.10:27155${url}`);
	const event = {
		url: full,
		request: new Request(full, {
			method,
			headers: key ? { authorization: `Bearer ${key}` } : {}
		}),
		cookies: {
			get: vi.fn(() => cookie),
			getAll: vi.fn(() => (cookie ? [{ name: 'km_session', value: cookie }] : [])),
			delete: vi.fn()
		},
		locals: {} as App.Locals,
		route: { id: route },
		params,
		isSubRequest: sub,
		getClientAddress: () => ip
	};
	const resolve = vi.fn(async () => new Response('reached'));
	let res: Response;
	try {
		res = await handle({ event: event as never, resolve });
	} catch (e) {
		// A page without a session is redirected to the login.
		res = new Response(null, { status: (e as { status: number }).status });
	}
	return { res, reached: resolve.mock.calls.length > 0, event };
}

const ROUTES_DIR = path.resolve(__dirname, '../../../../src/routes');

/** Every route id of the app: each folder with a server endpoint or a page. */
function routeIds(dir = ROUTES_DIR, id = ''): string[] {
	const entries = readdirSync(dir, { withFileTypes: true });
	const here = entries.some((e) => /^\+(server\.ts|page(\.server)?\.(ts|svelte))$/.test(e.name));
	return [
		...(here ? [id || '/'] : []),
		...entries
			.filter((e) => e.isDirectory())
			.flatMap((e) => routeIds(path.join(dir, e.name), `${id}/${e.name}`))
	];
}

/** A URL a request for this route id would carry. */
const urlOf = (id: string) => urlPath(id).replace(/\{[^}]+\}/g, 'health') || '/';

beforeEach(() => {
	_resetForTests();
	isAdmin = false;
	database();
});

describe('every route and method of the app', () => {
	const ids = routeIds();

	it('the walk sees the app', () => {
		expect(ids).toContain('/(protected)/api/settings/[key]');
		expect(ids).toContain('/(protected)/settings/users');
		expect(ids).toContain('/(protected)/settings/users/[id]');
		expect(ids).toContain('/(protected)/api/user/keys/[id]');
		for (const e of ENDPOINTS) expect(ids).toContain(e.route);
	});

	// An admin's key: the list, not the role, is what closes a route.
	it.each([false, true])('is refused unless listed (admin: %s)', async (admin) => {
		isAdmin = admin;
		const opened: string[] = [];
		for (const route of ids) {
			for (const method of METHODS) {
				_resetForTests();
				const params = { kind: 'health' };
				const { res, reached } = await send({
					method,
					route,
					params,
					path: urlOf(route),
					key: GOOD
				});
				if (reached) opened.push(`${method} ${route}`);
				else expect([403, 405]).toContain(res.status);
			}
		}
		expect(opened.sort()).toEqual(ENDPOINTS.map((e) => `${e.method} ${e.route}`).sort());
	});

	it('is this list, so opening one is a deliberate change', () => {
		expect(ENDPOINTS.map((e) => `${e.method} ${urlPath(e.route)}`).sort()).toEqual([
			'GET /api/devices',
			'GET /api/devices/{id}/last',
			'GET /api/devices/{id}/parked',
			'GET /api/drives',
			'GET /api/drives/compare',
			'GET /api/drives/series',
			'GET /api/drives/stats',
			'GET /api/drives/timeline',
			'GET /api/fuposta',
			'GET /api/h3-cell-dir',
			'GET /api/h3-cells/{z}/{x}/{y}',
			'GET /api/health',
			'GET /api/heat',
			'GET /api/observations',
			'GET /api/openapi.json',
			'GET /api/passes',
			'GET /api/places',
			'GET /api/places/dismissed',
			'GET /api/places/stays',
			'GET /api/predict-path',
			'GET /api/pulse',
			'GET /api/pulse/places',
			'GET /api/pulse/routine',
			'GET /api/reachability',
			'GET /api/review',
			'GET /api/status/{kind}',
			'GET /api/trip-replay/{deviceId}',
			'GET /api/trip-replay/{deviceId}/extent',
			'GET /api/vehicle',
			'POST /api/cell-stats',
			'POST /api/mcp',
			'POST /api/route-cells',
			'POST /api/route-eta',
			'POST /api/route-stats'
		]);
	});

	it('status: the admin-only kind and unknown kinds are closed', async () => {
		isAdmin = true;
		const route = '/(protected)/api/status/[kind]';
		for (const kind of ['config', 'other', '']) {
			const r = await send({ route, params: { kind }, path: `/api/status/${kind}`, key: GOOD });
			expect(r.res.status).toBe(403);
			expect(r.reached).toBe(false);
		}
		const r = await send({ route, params: { kind: 'progress' }, path: '/api/x', key: GOOD });
		expect(r.reached).toBe(true);
	});

	it('a path no route matches is closed', async () => {
		const r = await send({ path: '/api/nothing-here', key: GOOD });
		expect(r.res.status).toBe(403);
		expect(await r.res.json()).toMatchObject({ error: 'key_not_allowed' });
	});

	it('works under /api/ only, whatever the cookie says', async () => {
		isAdmin = true;
		for (const p of [
			'/',
			'/map',
			'/settings',
			'/settings/users',
			'/settings/users/new',
			'/settings/access-keys',
			'/login',
			'/tripshare/abc',
			'/auth/logout'
		]) {
			const r = await send({ path: p, key: GOOD, cookie: 'session' });
			expect(r.res.status, p).toBe(403);
			expect(r.reached, p).toBe(false);
		}
	});

	it('cannot manage keys, settings, users or the public share-token API', async () => {
		isAdmin = true;
		for (const [method, route, p] of [
			['GET', '/(protected)/api/user/keys', '/api/user/keys'],
			['POST', '/(protected)/api/user/keys', '/api/user/keys'],
			['DELETE', '/(protected)/api/user/keys/[id]', '/api/user/keys/4'],
			['PUT', '/(protected)/api/settings/[key]', '/api/settings/x'],
			['GET', '/(protected)/api/settings', '/api/settings'],
			['POST', '/(protected)/api/jobs', '/api/jobs'],
			['GET', '/(protected)/api/devices/[id]/phone', '/api/devices/1/phone'],
			['POST', '/api/share-tokens', '/api/share-tokens'],
			['GET', '/api/osmand', '/api/osmand']
		]) {
			const r = await send({ method, route, path: p, key: GOOD, cookie: 'session' });
			expect(r.res.status, `${method} ${p}`).toBe(403);
			expect(r.reached).toBe(false);
		}
	});
});

describe('a key replaces the session', () => {
	const drives = { route: '/(protected)/api/drives', path: '/api/drives' };

	it('a wrong key is 401 although the cookie is good', async () => {
		for (const key of [WRONG, 'kmk_damaged']) {
			const r = await send({ ...drives, key, cookie: 'session' });
			expect(r.res.status).toBe(401);
			expect(r.res.headers.get('www-authenticate')).toContain('Bearer');
			expect(r.reached).toBe(false);
			expect(r.event.cookies.get).not.toHaveBeenCalled();
			expect(r.event.cookies.getAll).not.toHaveBeenCalled();
			expect(r.event.locals.user).toBeUndefined();
		}
	});

	it('a good key never reads the cookie and marks the request', async () => {
		const r = await send({ ...drives, key: GOOD, cookie: 'session' });
		expect(r.reached).toBe(true);
		expect(r.event.cookies.get).not.toHaveBeenCalled();
			expect(r.event.cookies.getAll).not.toHaveBeenCalled();
		expect(r.event.locals).toMatchObject({ user: { id: 7 }, apiKey: { id: 4 } });
	});

	it('is not taken from the URL', async () => {
		const r = await send({ ...drives, path: `/api/drives?key=${GOOD}&access_token=${GOOD}` });
		expect(r.res.status).toBe(401);
		expect(r.reached).toBe(false);
	});

	it('answers 503, not 200, when the database cannot be asked', async () => {
		vi.mocked(kmQuery).mockRejectedValue(new Error('down'));
		const r = await send({ ...drives, key: GOOD });
		expect(r.res.status).toBe(503);
		expect(r.reached).toBe(false);
	});

	it('MCP takes a key only: a session is 401', async () => {
		for (const method of ['GET', 'POST', 'DELETE']) {
			const r = await send({ method, route: MCP_ROUTE, path: '/api/mcp', cookie: 'session' });
			expect(r.res.status).toBe(401);
			expect(r.res.headers.get('www-authenticate')).toContain('Bearer');
			expect(r.reached).toBe(false);
		}
	});

	it('MCP has no GET and no DELETE', async () => {
		for (const method of ['GET', 'DELETE', 'PUT']) {
			const r = await send({ method, route: MCP_ROUTE, path: '/api/mcp', key: GOOD });
			expect(r.res.status).toBe(405);
			expect(r.res.headers.get('allow')).toBe('POST');
		}
	});
});

describe('limits', () => {
	const call = { route: '/(protected)/api/drives', path: '/api/drives' };

	it(`lets a key make ${KEY_PER_MIN} requests a minute`, async () => {
		for (let i = 0; i < KEY_PER_MIN; i++) {
			expect((await send({ ...call, key: GOOD })).reached).toBe(true);
		}
		const r = await send({ ...call, key: GOOD, ip: '192.0.2.99' });
		expect(r.res.status).toBe(429);
		expect(Number(r.res.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(r.reached).toBe(false);
		// An MCP tool's own calls are not the caller's requests.
		expect((await send({ ...call, key: GOOD, sub: true })).reached).toBe(true);
	});

	it('stops looking keys up for an address that keeps sending wrong ones', async () => {
		for (let i = 0; i < BAD_PER_MIN; i++) {
			expect((await send({ ...call, key: WRONG })).res.status).toBe(401);
		}
		vi.mocked(kmQuery).mockClear();
		const r = await send({ ...call, key: WRONG });
		expect(r.res.status).toBe(429);
		expect(Number(r.res.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await send({ ...call, key: GOOD })).res.status).toBe(429);
		expect(kmQuery).not.toHaveBeenCalled();
		// Another address is not affected.
		expect((await send({ ...call, key: GOOD, ip: '192.0.2.99' })).reached).toBe(true);
	});

	it('holds against a parallel burst of wrong keys', async () => {
		const all = await Promise.all(
			Array.from({ length: BAD_PER_MIN + 20 }, () => send({ ...call, key: WRONG }))
		);
		expect(all.filter((r) => r.res.status === 401)).toHaveLength(BAD_PER_MIN);
		expect(all.filter((r) => r.res.status === 429)).toHaveLength(20);
	});
});

describe("a key reads its owner's devices only", () => {
	/** Through the hook, then the route's own handler. */
	async function get(
		module: { GET: (e: never) => Response | Promise<Response> },
		route: string,
		url: string,
		params: Record<string, string> = {}
	) {
		const { event, reached } = await send({ route, path: url, params, key: GOOD });
		expect(reached).toBe(true);
		try {
			const res = await module.GET(event as never);
			return { status: res.status, body: await res.json() };
		} catch (e) {
			return { status: (e as { status: number }).status, body: null };
		}
	}

	it('another device is 403, its positions never read', async () => {
		const drives = await import('../../../../src/routes/(protected)/api/drives/+server');
		const last = await import('../../../../src/routes/(protected)/api/devices/[id]/last/+server');
		const from = 'from=2026-03-01T00:00:00Z&to=2026-03-02T00:00:00Z';
		for (const device of ['a:2', 'b:1']) {
			const r = await get(drives, '/(protected)/api/drives', `/api/drives?device=${device}&${from}`);
			expect(r.status).toBe(403);
		}
		const route = '/(protected)/api/devices/[id]/last';
		expect((await get(last, route, '/api/devices/2/last?server=a', { id: '2' })).status).toBe(403);
		expect((await get(last, route, '/api/devices/2/last', { id: '2' })).status).toBe(403);
		expect(kmQueryLong).not.toHaveBeenCalled();
		const sql = vi.mocked(kmQuery).mock.calls.map(([s]) => String(s));
		expect(sql.some((s) => /km_positions|km_pruned/.test(s))).toBe(false);
	});

	it('gets its device list without the identifier a phone posts with and the personal details', async () => {
		const devices = await import('../../../../src/routes/(protected)/api/devices/+server');
		const r = await get(devices, '/(protected)/api/devices', '/api/devices');
		expect(r.body).toEqual([
			{ serverId: 'a', id: 1, name: 'One', disabled: false, lastFixtime: null, category: 'van', model: 'Tracker' }
		]);
		expect(JSON.stringify(r.body)).not.toContain('secret-');
	});
});
