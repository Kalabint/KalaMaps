import { describe, it, expect, vi, beforeEach } from 'vitest';

// The callback runs for real; everything it reaches over the network or the DB is a stub.
vi.mock('$lib/server/connections', () => ({
	resolveOidcConfig: vi.fn(async () => ({
		enabled: true,
		clientId: 'id',
		clientSecret: 's',
		issuer: 'https://idp',
		internalBase: 'http://idp',
		redirectUri: 'http://x/auth/callback'
	}))
}));
vi.mock('$lib/server/config', () => ({
	traccarConfig: { apiUrl: 'http://traccar/api' },
	getOidcDiscovery: vi.fn(async () => ({ token_endpoint: 'http://idp/token' })),
	toInternalUrl: (u: string) => u
}));
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn(async () => false) }));
vi.mock('$lib/server/devices', () => ({ importDevicesForUser: vi.fn() }));
vi.mock('$lib/server/userPrefs', () => ({ setUserPrefs: vi.fn() }));
const audit = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/security/audit', () => ({ audit }));
const upsert = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/users', () => ({ upsertOidcUser: upsert }));
const createSession = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/security/session', () => ({
	createSession,
	cookieOptions: () => ({}),
	setSessionCookie: async (e: { cookies: { set: (n: string, v: string, o: object) => void } }, t: string) =>
		e.cookies.set('km_session', t, {})
}));

import { GET } from '../../../src/routes/auth/callback/+server';

function run() {
	const fetch = vi.fn(async (url: string) => ({
		ok: true,
		status: 200,
		json: async () => (String(url).endsWith('/token') ? { access_token: 't' } : { sub: '5' })
	}));
	const set = vi.fn();
	const event = {
		url: new URL('http://x/auth/callback?code=c&state=s'),
		cookies: { get: (n: string) => (n === 'oidc_state' ? 's' : undefined), set, delete: vi.fn() },
		fetch,
		request: new Request('http://x/auth/callback'),
		getClientAddress: () => '1.2.3.4'
	};
	const result = (async () => GET(event as never))().catch((e) => e as { status: number; location: string });
	return { set, result };
}

beforeEach(() => {
	upsert.mockReset();
	createSession.mockReset().mockResolvedValue('tok');
	audit.mockReset();
});

describe('OIDC callback account state', () => {
	it('refuses an expired account before any session is made', async () => {
		upsert.mockResolvedValue({ id: 3, disabled: false, expired: true, created: false });
		const { set, result } = run();
		const r = (await result) as { status: number; location: string };
		expect(r).toMatchObject({ status: 303 });
		expect(r.location).toContain('/?error=');
		expect(createSession).not.toHaveBeenCalled();
		expect(set).not.toHaveBeenCalled();
	});

	it('refuses when the session insert is refused (account changed meanwhile)', async () => {
		upsert.mockResolvedValue({ id: 3, disabled: false, expired: false, created: false });
		createSession.mockResolvedValue(null);
		const { set, result } = run();
		expect(await result).toMatchObject({ status: 303 });
		expect(set).not.toHaveBeenCalled();
		expect(audit.mock.calls.some((c) => c[1] === 'login')).toBe(false);
	});

	it('signs a valid account in', async () => {
		upsert.mockResolvedValue({ id: 3, disabled: false, expired: false, created: false });
		const { set, result } = run();
		expect(await result).toMatchObject({ status: 303, location: '/map' });
		expect(set).toHaveBeenCalledWith('km_session', 'tok', expect.anything());
		expect(audit.mock.calls.some((c) => c[1] === 'login')).toBe(true);
	});
});
