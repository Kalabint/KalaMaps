import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Redirect } from '@sveltejs/kit';

// The login action talks to kalamaps_db through kmQuery — mock the DB edge only,
// so the action, user lookup, password verify, and session create code all run for real.
vi.mock('../../../src/lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn()
}));

vi.mock('../../../src/lib/server/security/password', async (orig) => {
	const real = await orig<typeof import('../../../src/lib/server/security/password')>();
	return { ...real, verifyPassword: vi.fn(real.verifyPassword) };
});

import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import { actions } from '../../../src/routes/+page.server';
import { hashPassword, verifyPassword } from '../../../src/lib/server/security/password';

const kmQueryMock = vi.mocked(kmQuery);
const verifyPasswordMock = vi.mocked(verifyPassword);

function makeEvent(fields: Record<string, string>) {
	const request = new Request('http://localhost/?/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		// A string, not the URLSearchParams itself: under jsdom that class is jsdom's, and
		// Node's Request (undici 6.29, Node 22.23) rejects one that is not its own.
		body: new URLSearchParams(fields).toString()
	});
	const setCookies: Record<string, string> = {};
	const cookies = {
		set: (name: string, value: string) => {
			setCookies[name] = value;
		},
		get: () => undefined,
		delete: () => {}
	};
	return { event: { request, cookies } as never, setCookies };
}

type LoginAction = (event: never) => Promise<{ status?: number; data?: unknown } | never>;
const login = actions.login as unknown as LoginAction;

describe('local login action', () => {
	beforeEach(() => {
		kmQueryMock.mockReset();
		verifyPasswordMock.mockClear();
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

	it('first-run setup creates an admin and signs in while km_users is empty', async () => {
		// 1st: count, 2nd: insert user RETURNING id, 3rd: session insert
		kmQueryMock
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ n: 0 }] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: '1' }] } as never)
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);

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
		// the user insert sets is_admin=true
		expect(kmQueryMock.mock.calls[1][1]).toContain(true);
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
