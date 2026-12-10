import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));
import { kmQuery } from '../../../../src/lib/server/storage/kalamapsDb';

import {
	cookieOptions,
	createSession,
	sessionCookieOptions
} from '../../../../src/lib/server/security/session';

function ev(peer: string, headers: Record<string, string> = {}) {
	return {
		request: new Request('http://192.0.2.10:27155/', { headers }),
		getClientAddress: () => peer
	};
}

afterEach(() => vi.unstubAllEnvs());

describe('cookie options', () => {
	it('are Secure by request scheme, not by NODE_ENV', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		for (const env of ['production', 'development']) {
			vi.stubEnv('NODE_ENV', env);
			expect(cookieOptions(ev('192.168.1.5')).secure).toBe(false);
			expect(cookieOptions(ev('10.0.0.1', { 'x-forwarded-proto': 'https' })).secure).toBe(true);
			expect(cookieOptions(ev('10.0.0.1', { 'x-forwarded-proto': 'http' })).secure).toBe(false);
		}
	});

	it('carry the session lifetime and the shared attributes', () => {
		const o = sessionCookieOptions(ev('192.168.1.5'));
		expect(o).toMatchObject({ path: '/', httpOnly: true, sameSite: 'lax', maxAge: 604800 });
		expect(cookieOptions(ev('192.168.1.5'), { maxAge: 0 }).maxAge).toBe(0);
	});
});

describe('createSession', () => {
	it('inserts only for the account state the caller verified, under a row lock', async () => {
		vi.mocked(kmQuery).mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);
		const token = await createSession(7, 'scrypt$hash');
		expect(token).toMatch(/^[\w-]{43}$/);
		const [sql, params] = vi.mocked(kmQuery).mock.calls.at(-1)!;
		const flat = String(sql).replace(/\s+/g, ' ');
		expect(flat).toContain('NOT disabled');
		expect(flat).toContain('expires_at > now()');
		expect(flat).toContain('password_hash = $4');
		expect(flat).toContain('FOR SHARE');
		expect(params![1]).toBe(7);
		expect(params![3]).toBe('scrypt$hash');
	});

	it('returns null, and no token, when the insert matched no account row', async () => {
		vi.mocked(kmQuery).mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		expect(await createSession(7, 'old-hash')).toBeNull();
	});

	it('without a verified hash (new or OIDC account) it does not compare one', async () => {
		vi.mocked(kmQuery).mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);
		await createSession(7);
		expect(vi.mocked(kmQuery).mock.calls.at(-1)![1]![3]).toBeNull();
	});
});
