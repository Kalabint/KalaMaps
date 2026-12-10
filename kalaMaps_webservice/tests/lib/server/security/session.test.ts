import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { cookieOptions, sessionCookieOptions } from '../../../../src/lib/server/security/session';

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
