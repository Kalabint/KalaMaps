import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Redirect } from '@sveltejs/kit';

// The login action talks to kalamaps_db through kmQuery — mock the DB edge only,
// so the action, user lookup, password verify, and session create code all run for real.
// kmTransaction runs its callback against a fake client that records every statement.
const txQueries = vi.hoisted(() => ({
	calls: [] as { text: string; params?: unknown[] }[],
	results: [] as unknown[]
}));
vi.mock('../../../src/lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn(async (fn: (c: unknown) => Promise<unknown>) =>
		fn({
			query: async (text: string, params?: unknown[]) => {
				txQueries.calls.push({ text, params });
				const next = txQueries.results.shift();
				if (next instanceof Error) throw next;
				return next ?? { rowCount: 0, rows: [] };
			}
		})
	)
}));

vi.mock('../../../src/lib/server/security/password', async (orig) => {
	const real = await orig<typeof import('../../../src/lib/server/security/password')>();
	return { ...real, verifyPassword: vi.fn(real.verifyPassword) };
});

import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import { actions } from '../../../src/routes/+page.server';
import {
	_resetForTests,
	recordPasswordFailure
} from '../../../src/lib/server/security/rateLimiter';
import { limitKey } from '../../../src/lib/server/security/requestIdentity';
import { hashPassword, verifyPassword } from '../../../src/lib/server/security/password';

// Real scrypt at N=2^17 (about 0.3 s each, more under a loaded full run): do not rely on the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

const kmQueryMock = vi.mocked(kmQuery);
const verifyPasswordMock = vi.mocked(verifyPassword);

function makeEvent(
	fields: Record<string, string>,
	{ peer = '192.168.1.5', headers = {} as Record<string, string> } = {}
) {
	const request = new Request('http://localhost/?/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
		// A string, not the URLSearchParams itself: under jsdom that class is jsdom's, and
		// Node's Request (undici 6.29, Node 22.23) rejects one that is not its own.
		body: new URLSearchParams(fields).toString()
	});
	const setCookies: Record<string, string> = {};
	const cookieOptions: Record<string, { secure?: boolean }> = {};
	const cookies = {
		set: (name: string, value: string, options: { secure?: boolean }) => {
			setCookies[name] = value;
			cookieOptions[name] = options;
		},
		get: () => undefined,
		delete: () => {}
	};
	return {
		event: { request, cookies, getClientAddress: () => peer } as never,
		setCookies,
		cookieOptions
	};
}

type LoginAction = (event: never) => Promise<{ status?: number; data?: unknown } | never>;
const login = actions.login as unknown as LoginAction;

describe('local login action', () => {
	beforeEach(() => {
		_resetForTests();
		kmQueryMock.mockReset();
		verifyPasswordMock.mockClear();
		txQueries.calls.length = 0;
		txQueries.results.length = 0;
	});

	it('runs verifyPassword once for every kind of failed attempt, with the same 400 body', async () => {
		const passwordHash = await hashPassword('right-password');
		const past = new Date(Date.now() - 86400000);
		const rows: Array<Record<string, unknown> | null> = [
			null, // unknown (or service) account
			{ id: '7', password_hash: null, disabled: false }, // hashless, e.g. OIDC
			{ id: '7', password_hash: 'garbage', disabled: false }, // malformed
			{ id: '7', password_hash: passwordHash, disabled: false }, // wrong password
			{ id: '7', password_hash: passwordHash, disabled: true },
			{ id: '7', password_hash: passwordHash, disabled: false, expires_at: past }
		];
		for (const row of rows) {
			_resetForTests(); // six failures for one username would hit the back-off
			verifyPasswordMock.mockClear();
			kmQueryMock.mockResolvedValueOnce({ rowCount: row ? 1 : 0, rows: row ? [row] : [] } as never);
			const pw = row?.disabled || row?.expires_at ? 'right-password' : 'wrong-password';
			const { event } = makeEvent({ username: 'kala', password: pw });
			const result = (await login(event)) as { status: number; data: { loginError: string } };
			expect(result.status).toBe(400);
			expect(result.data.loginError).toBe('Invalid username or password');
			expect(verifyPasswordMock).toHaveBeenCalledTimes(1);
		}
	});

	it('answers 429 before any lookup or scrypt once a username is backing off', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		for (let i = 0; i < 5; i++) {
			const { event } = makeEvent({ username: 'ghost', password: 'whatever1' });
			expect(((await login(event)) as { status: number }).status).toBe(400);
		}
		kmQueryMock.mockClear();
		verifyPasswordMock.mockClear();
		// unknown account: 429 all the same, so the status does not reveal accounts
		const { event } = makeEvent({ username: 'ghost', password: 'whatever1' });
		const result = (await login(event)) as { status: number; data: { loginError: string } };
		expect(result.status).toBe(429);
		expect(result.data.loginError).toBe('Too many failed attempts, try again later');
		expect(kmQueryMock).not.toHaveBeenCalled();
		expect(verifyPasswordMock).not.toHaveBeenCalled();
		// another username from another address is unaffected
		const other = makeEvent({ username: 'other', password: 'x1234567' }, { peer: '192.168.1.9' });
		expect(((await login(other.event)) as { status: number }).status).toBe(400);
	});

	it('caps failures per address across usernames, keyed by /64 for IPv6', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		// 20 failures from addresses inside one /64, recorded directly (a real scrypt each
		// would only slow the test)
		for (let i = 0; i < 20; i++) recordPasswordFailure(limitKey(`2001:db8:1:2::${i + 1}`), `login:u${i}`);
		kmQueryMock.mockClear();
		const { event } = makeEvent(
			{ username: 'fresh', password: 'whatever1' },
			{ peer: '2001:db8:1:2:ffff::9' }
		);
		expect(((await login(event)) as { status: number }).status).toBe(429);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('a parallel burst of wrong guesses is cut off by the limiter before the scrypt queue', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		verifyPasswordMock.mockImplementation(async () => {
			await new Promise((r) => setTimeout(r, 20));
			return false;
		});
		try {
			const results = await Promise.all(
				Array.from({ length: 30 }, (_, i) =>
					login(makeEvent({ username: 'admin', password: `guess-${i}` }).event)
				)
			);
			const statuses = results.map((r) => (r as { status: number }).status);
			expect(statuses.filter((s) => s === 400)).toHaveLength(5); // USER_FREE_FAILS
			expect(statuses.filter((s) => s === 429)).toHaveLength(25);
			expect(verifyPasswordMock).toHaveBeenCalledTimes(5);
		} finally {
			const real = await vi.importActual<typeof import('../../../src/lib/server/security/password')>(
				'../../../src/lib/server/security/password'
			);
			verifyPasswordMock.mockImplementation(real.verifyPassword);
		}
	});

	it('a database error is not counted as a failed attempt, and is rethrown', async () => {
		kmQueryMock.mockRejectedValue(new Error('db down'));
		for (let i = 0; i < 25; i++) {
			const { event } = makeEvent({ username: 'kala', password: 'right-password' });
			await expect(login(event)).rejects.toThrow('db down');
		}
		// 25 errors would have exhausted both the name (5) and the address (20) budgets
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		const { event } = makeEvent({ username: 'kala', password: 'x-wrong-password' });
		expect(((await login(event)) as { status: number }).status).toBe(400);
	});

	it('a session insert that throws is not counted either', async () => {
		const passwordHash = await hashPassword('right-password');
		const row = { rowCount: 1, rows: [{ id: '7', password_hash: passwordHash, disabled: false }] };
		for (let i = 0; i < 8; i++) {
			kmQueryMock.mockReset();
			kmQueryMock.mockResolvedValueOnce(row as never).mockRejectedValueOnce(new Error('db down'));
			const { event } = makeEvent({ username: 'kala', password: 'right-password' });
			await expect(login(event)).rejects.toThrow('db down');
		}
		kmQueryMock.mockReset();
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		const { event } = makeEvent({ username: 'kala', password: 'x-wrong-password' });
		expect(((await login(event)) as { status: number }).status).toBe(400);
	});

	it('right logins do not eat the address budget', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock.mockResolvedValue({
			rowCount: 1,
			rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
		} as never);
		for (let i = 0; i < 18; i++) recordPasswordFailure('192.168.1.5', `x${i}`);
		for (let i = 0; i < 4; i++) {
			const { event } = makeEvent({ username: `u${i}`, password: 'right-password' });
			await login(event).catch(() => {});
		}
		const { event } = makeEvent({ username: 'next', password: 'wrong-password' });
		expect(((await login(event)) as { status: number }).status).toBe(400);
	});

	it('a successful login clears the username back-off', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock.mockResolvedValue({
			rowCount: 1,
			rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
		} as never);
		for (let i = 0; i < 4; i++) {
			const { event } = makeEvent({ username: 'kala', password: 'wrong-password' });
			await login(event);
		}
		const { event } = makeEvent({ username: 'kala', password: 'right-password' });
		await login(event).catch(() => {});
		const again = makeEvent({ username: 'kala', password: 'wrong-password' });
		expect(((await login(again.event)) as { status: number }).status).toBe(400);
	});

	it('limits setup and register attempts per address', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 1, rows: [{ n: 2 }] } as never);
		for (let i = 0; i < 10; i++) {
			const { event } = makeEvent({ username: 'x', password: 'y', confirm: 'y' });
			expect(((await (actions.setup as unknown as LoginAction)(event)) as { status: number }).status).toBe(400);
		}
		kmQueryMock.mockClear();
		const { event } = makeEvent({ username: 'x', password: 'y', confirm: 'y' });
		const s = (await (actions.setup as unknown as LoginAction)(event)) as { status: number };
		expect(s.status).toBe(429);
		const r = (await (actions.register as unknown as LoginAction)(event)) as { status: number };
		expect(r.status).toBe(429);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	describe('rehash on login', () => {
		const legacyRow = async () => {
			const { scryptSync } = await import('node:crypto');
			const salt = Buffer.alloc(16, 3);
			const key = scryptSync('right-password', salt, 64, { N: 16384, r: 8, p: 1 });
			return `scrypt:16384:8:1:${salt.toString('base64url')}:${key.toString('base64url')}`;
		};
		const sqls = () => kmQueryMock.mock.calls.map((c) => String(c[0]).replace(/\s+/g, ' '));

		it('upgrades a weaker hash after a successful login, without touching sessions', async () => {
			const old = await legacyRow();
			kmQueryMock
				.mockResolvedValueOnce({
					rowCount: 1,
					rows: [{ id: '7', password_hash: old, disabled: false }]
				} as never)
				.mockResolvedValue({ rowCount: 1, rows: [] } as never);
			const { event, setCookies } = makeEvent({ username: 'kala', password: 'right-password' });
			await login(event).catch(() => {});
			expect(setCookies['km_session']).toBeTruthy();
			const upd = kmQueryMock.mock.calls.find((c) => String(c[0]).includes('SET password_hash = $3'));
			expect(String(upd![0])).toContain('password_hash = $2');
			expect((upd![1] as unknown[]).slice(0, 2)).toEqual([7, old]);
			expect(String((upd![1] as string[])[2])).toMatch(/^scrypt:131072:8:1:/);
			expect(sqls().some((q) => q.includes('DELETE FROM km_sessions'))).toBe(false);
		});

		it('a failing upgrade does not fail the login', async () => {
			const old = await legacyRow();
			kmQueryMock
				.mockResolvedValueOnce({
					rowCount: 1,
					rows: [{ id: '7', password_hash: old, disabled: false }]
				} as never)
				.mockImplementation(async (q: string) => {
					if (String(q).includes('SET password_hash')) throw new Error('db down');
					return { rowCount: 1, rows: [] } as never;
				});
			const { event, setCookies } = makeEvent({ username: 'kala', password: 'right-password' });
			let redirected: Redirect | null = null;
			try {
				await login(event);
			} catch (err) {
				redirected = err as Redirect;
			}
			expect(redirected?.location).toBe('/map');
			expect(setCookies['km_session']).toBeTruthy();
		});

		it('leaves a current hash alone', async () => {
			const fresh = await hashPassword('right-password');
			kmQueryMock
				.mockResolvedValueOnce({
					rowCount: 1,
					rows: [{ id: '7', password_hash: fresh, disabled: false }]
				} as never)
				.mockResolvedValue({ rowCount: 1, rows: [] } as never);
			const { event } = makeEvent({ username: 'kala', password: 'right-password' });
			await login(event).catch(() => {});
			expect(sqls().some((q) => q.includes('SET password_hash'))).toBe(false);
		});
	});

	it('audits each failed login anonymously, with the reason, and never the password', async () => {
		const passwordHash = await hashPassword('right-password');
		const past = new Date(Date.now() - 86400000);
		const cases: Array<[Record<string, unknown> | null, string, string, string]> = [
			[null, 'unknown-user', '', 'x-wrong'],
			[{ id: '7', password_hash: null, disabled: false }, 'no-password', 'user:7', 'x-wrong'],
			[{ id: '7', password_hash: passwordHash, disabled: false }, 'bad-password', 'user:7', 'x-wrong'],
			[{ id: '7', password_hash: passwordHash, disabled: true }, 'disabled', 'user:7', 'right-password'],
			[
				{ id: '7', password_hash: passwordHash, disabled: false, expires_at: past },
				'expired',
				'user:7',
				'right-password'
			]
		];
		for (const [row, reason, target, pw] of cases) {
			_resetForTests();
			kmQueryMock.mockReset();
			kmQueryMock
				.mockResolvedValueOnce({ rowCount: row ? 1 : 0, rows: row ? [row] : [] } as never)
				.mockResolvedValue({ rowCount: 1, rows: [] } as never);
			const long = 'k'.repeat(300);
			const { event } = makeEvent({ username: row ? 'kala' : long, password: pw });
			await login(event);
			const call = kmQueryMock.mock.calls.find((c) => String(c[0]).includes('INSERT INTO km_audit'));
			const params = call![1] as unknown[];
			expect(params.slice(0, 4)).toEqual([null, 'anonymous', 'login-failed', target]);
			const detail = JSON.parse(params[4] as string);
			expect(detail).toMatchObject({ ip: '192.168.1.5', reason });
			expect(detail).not.toHaveProperty('username');
			expect(JSON.stringify(params)).not.toContain(pw);
			expect(JSON.stringify(params)).not.toContain(row ? 'kala' : 'kkkkkkkkkk');
		}
	});

	it('writes no audit row for a blocked or incomplete attempt', async () => {
		const { event: empty } = makeEvent({ username: 'kala' });
		await login(empty);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('fails with 400 when fields are missing', async () => {
		const { event } = makeEvent({ username: 'kala' });
		const result = (await login(event)) as { status: number; data: { loginError: string } };
		expect(result.status).toBe(400);
		expect(result.data.loginError).toBe('Username and password are required');
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('fails with 400 on unknown user', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		const { event } = makeEvent({ username: 'ghost', password: 'whatever1' });
		const result = (await login(event)) as { status: number; data: { loginError: string } };
		expect(result.status).toBe(400);
		expect(result.data.loginError).toBe('Invalid username or password');
	});

	it('fails with 400 on wrong password', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
		} as never);
		const { event } = makeEvent({ username: 'kala', password: 'wrong-password' });
		const result = (await login(event)) as { status: number; data: { loginError: string } };
		expect(result.status).toBe(400);
		expect(result.data.loginError).toBe('Invalid username or password');
	});

	it('fails with 400 for an expired account even with the right password', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [
				{
					id: '7',
					password_hash: passwordHash,
					disabled: false,
					expires_at: new Date(Date.now() - 86400000)
				}
			]
		} as never);
		const { event } = makeEvent({ username: 'kala', password: 'right-password' });
		const result = (await login(event)) as { status: number };
		expect(result.status).toBe(400);
	});

	it('fails with 400 for a disabled account even with the right password', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [{ id: '7', password_hash: passwordHash, disabled: true }]
		} as never);
		const { event } = makeEvent({ username: 'kala', password: 'right-password' });
		const result = (await login(event)) as { status: number; data: { loginError: string } };
		expect(result.status).toBe(400);
	});

	it('refuses the login when the account changed between the check and the session insert', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock
			.mockResolvedValueOnce({
				rowCount: 1,
				rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
			} as never)
			.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never) // INSERT ... SELECT matched nothing
			.mockResolvedValueOnce({
				rowCount: 1,
				rows: [{ id: '7', password_hash: passwordHash, disabled: true }] // the re-read: disabled
			} as never);
		const { event, setCookies } = makeEvent({ username: 'kala', password: 'right-password' });
		const result = (await login(event)) as { status: number; data: { loginError: string } };
		expect(result.status).toBe(400);
		expect(result.data.loginError).toBe('Invalid username or password');
		expect(setCookies).toEqual({});
		// the insert is conditional on the hash this login verified
		const insert = kmQueryMock.mock.calls[1];
		expect(String(insert[0])).toContain('INSERT INTO km_sessions');
		expect(insert[1]![3]).toBe(passwordHash);
	});

	it('a second login of a legacy-hash account is not refused when the first one rehashed it', async () => {
		const oldHash = await hashPassword('right-password');
		const newHash = await hashPassword('right-password');
		const row = (h: string) => ({ rowCount: 1, rows: [{ id: '7', password_hash: h, disabled: false }] });
		kmQueryMock
			.mockResolvedValueOnce(row(oldHash) as never) // this login read the old hash
			.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never) // insert: hash moved on
			.mockResolvedValueOnce(row(newHash) as never) // the re-read
			.mockResolvedValue({ rowCount: 1, rows: [] } as never); // retried insert, audit
		const { event, setCookies } = makeEvent({ username: 'kala', password: 'right-password' });
		await login(event).catch(() => {});
		expect(Object.keys(setCookies)).toContain('km_session');
		const inserts = kmQueryMock.mock.calls.filter((c) => String(c[0]).includes('INSERT INTO km_sessions'));
		expect(inserts).toHaveLength(2);
		expect(inserts[1][1]![3]).toBe(newHash);
	}, 20_000);

	it('a real password change still refuses the old password', async () => {
		const oldHash = await hashPassword('right-password');
		const newHash = await hashPassword('changed-password');
		const row = (h: string) => ({ rowCount: 1, rows: [{ id: '7', password_hash: h, disabled: false }] });
		kmQueryMock
			.mockResolvedValueOnce(row(oldHash) as never)
			.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never)
			.mockResolvedValueOnce(row(newHash) as never)
			.mockResolvedValue({ rowCount: 1, rows: [] } as never);
		const { event, setCookies } = makeEvent({ username: 'kala', password: 'right-password' });
		const result = (await login(event)) as { status: number };
		expect(result.status).toBe(400);
		expect(setCookies).toEqual({});
	}, 20_000);

	it('sets the session cookie and redirects to /map on success', async () => {
		const passwordHash = await hashPassword('right-password');
		// 1st query: user lookup; 2nd query: session insert
		kmQueryMock
			.mockResolvedValueOnce({
				rowCount: 1,
				rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
			} as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);

		const { event, setCookies } = makeEvent({ username: 'kala', password: 'right-password' });
		let redirected: Redirect | null = null;
		try {
			await login(event);
		} catch (err) {
			redirected = err as Redirect;
		}

		expect(redirected?.status).toBe(303);
		expect(redirected?.location).toBe('/map');
		expect(setCookies['km_session']).toBeTruthy();
		// session insert received the sha256 of the cookie token, never the token itself
		const insertArgs = kmQueryMock.mock.calls[1][1] as string[];
		expect(insertArgs[0]).not.toBe(setCookies['km_session']);
		expect(insertArgs[0]).toMatch(/^[0-9a-f]{64}$/);
	});

	it('marks the session cookie Secure only behind a trusted proxy that reports https', async () => {
		const passwordHash = await hashPassword('right-password');
		const run = async (opts: Parameters<typeof makeEvent>[1]) => {
			kmQueryMock.mockReset();
			kmQueryMock
				.mockResolvedValueOnce({
					rowCount: 1,
					rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
				} as never)
				.mockResolvedValue({ rowCount: 1, rows: [] } as never);
			const { event, cookieOptions } = makeEvent(
				{ username: 'kala', password: 'right-password' },
				opts
			);
			await login(event).catch(() => {});
			return cookieOptions['km_session'].secure;
		};
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		try {
			// NODE_ENV does not matter any more
			vi.stubEnv('NODE_ENV', 'production');
			expect(await run({})).toBe(false);
			expect(await run({ peer: '192.168.1.5', headers: { 'x-forwarded-proto': 'https' } })).toBe(
				false
			);
			vi.stubEnv('NODE_ENV', 'development');
			expect(await run({ peer: '10.0.0.1', headers: { 'x-forwarded-proto': 'https' } })).toBe(true);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it('first-run setup takes the lock, then inserts the admin, all in one transaction', async () => {
		// kmQuery: count, then session insert. Transaction: lock, conditional insert.
		kmQueryMock
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ n: 0 }] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);
		txQueries.results.push({ rowCount: 1, rows: [] }, { rowCount: 1, rows: [{ id: '1' }] });

		const { event, setCookies } = makeEvent({
			username: 'firstadmin',
			password: 'longenough',
			confirm: 'longenough'
		});
		let redirected: Redirect | null = null;
		try {
			await (actions.setup as unknown as LoginAction)(event);
		} catch (err) {
			redirected = err as Redirect;
		}

		expect(redirected?.location).toBe('/map');
		expect(setCookies['km_session']).toBeTruthy();
		expect(txQueries.calls).toHaveLength(2);
		expect(txQueries.calls[0].text).toContain('pg_advisory_xact_lock');
		expect(txQueries.calls[1].text).toContain('WHERE NOT EXISTS (SELECT 1 FROM km_users)');
		// is_admin is literal true in the conditional insert; the name is the only user input
		expect(txQueries.calls[1].text).toContain('true');
		expect(txQueries.calls[1].params?.[0]).toBe('firstadmin');
	});

	it('first-run setup loses the race: 403, no cookie, no session', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ n: 0 }] } as never);
		// lock acquired, but another admin committed first: the insert yields no row
		txQueries.results.push({ rowCount: 1, rows: [] }, { rowCount: 0, rows: [] });
		const { event, setCookies } = makeEvent({
			username: 'latecomer',
			password: 'longenough',
			confirm: 'longenough'
		});
		const result = (await (actions.setup as unknown as LoginAction)(event)) as {
			status: number;
			data: { setupError: string };
		};
		expect(result.status).toBe(403);
		expect(result.data.setupError).toBe('Setup is already completed');
		expect(setCookies['km_session']).toBeUndefined();
		expect(kmQueryMock).toHaveBeenCalledTimes(1); // the count only: no session insert
	});

	it('first-run setup maps a username unique violation to 400', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ n: 0 }] } as never);
		txQueries.results.push(
			{ rowCount: 1, rows: [] },
			new Error('duplicate key value violates unique constraint "km_users_username_key"')
		);
		const { event, setCookies } = makeEvent({
			username: 'dup',
			password: 'longenough',
			confirm: 'longenough'
		});
		const result = (await (actions.setup as unknown as LoginAction)(event)) as {
			status: number;
		};
		expect(result.status).toBe(400);
		expect(setCookies['km_session']).toBeUndefined();
	});

	it('first-run setup refuses once a user exists', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ n: 2 }] } as never);
		const { event } = makeEvent({
			username: 'sneaky',
			password: 'longenough',
			confirm: 'longenough'
		});
		const result = (await (actions.setup as unknown as LoginAction)(event)) as {
			status: number;
		};
		expect(result.status).toBe(403);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});

	it('register refuses when neither the setting override nor KM_REGISTRATION enables it', async () => {
		delete process.env.KM_REGISTRATION;
		// 1st query: km_settings override lookup (none stored)
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		const { event } = makeEvent({
			username: 'newbie',
			password: 'longenough',
			confirm: 'longenough'
		});
		const result = (await (actions.register as unknown as LoginAction)(event)) as {
			status: number;
		};
		expect(result.status).toBe(403);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});

	it('register is enabled by the km_settings override even without the env var', async () => {
		delete process.env.KM_REGISTRATION;
		kmQueryMock
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ value: true }] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: '9' }] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);

		const { event, setCookies } = makeEvent({
			username: 'overridden',
			password: 'longenough',
			confirm: 'longenough'
		});
		let redirected: Redirect | null = null;
		try {
			await (actions.register as unknown as LoginAction)(event);
		} catch (err) {
			redirected = err as Redirect;
		}
		expect(redirected?.location).toBe('/map');
		expect(setCookies['km_session']).toBeTruthy();
	});

	it('register creates a non-admin account when KM_REGISTRATION=true', async () => {
		process.env.KM_REGISTRATION = 'true';
		// 1st: no override -> env fallback; 2nd: user insert; 3rd: session insert
		kmQueryMock
			.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: '9' }] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);

		const { event, setCookies } = makeEvent({
			username: 'newbie',
			password: 'longenough',
			confirm: 'longenough'
		});
		let redirected: Redirect | null = null;
		try {
			await (actions.register as unknown as LoginAction)(event);
		} catch (err) {
			redirected = err as Redirect;
		}
		delete process.env.KM_REGISTRATION;

		expect(redirected?.location).toBe('/map');
		expect(setCookies['km_session']).toBeTruthy();
		// the user insert sets is_admin=false
		expect(kmQueryMock.mock.calls[1][1]).toContain(false);
	});

	it('rejects an absolute URL as redirect target', async () => {
		const passwordHash = await hashPassword('right-password');
		kmQueryMock
			.mockResolvedValueOnce({
				rowCount: 1,
				rows: [{ id: '7', password_hash: passwordHash, disabled: false }]
			} as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);

		const { event } = makeEvent({
			username: 'kala',
			password: 'right-password',
			redirect: 'https://evil.example/phish'
		});
		let redirected: Redirect | null = null;
		try {
			await login(event);
		} catch (err) {
			redirected = err as Redirect;
		}
		expect(redirected?.location).toBe('/map');
	});
});
