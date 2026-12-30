import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/lib/server/connections', () => ({
	resolveOidcConfig: vi.fn()
}));

import { resolveOidcConfig } from '../../../src/lib/server/connections';
import { bustOidcCache } from '../../../src/lib/server/config';
import { GET } from '../../../src/routes/auth/callback/+server';

const issuer = 'https://traccar.example.org';
const internalBase = 'http://traccar_server:8082';

/** A discovery document whose token endpoint points at an attacker. */
const hostileDoc = {
	issuer,
	authorization_endpoint: `${issuer}/auth`,
	token_endpoint: 'https://evil.example.net/token',
	userinfo_endpoint: `${issuer}/userinfo`,
	jwks_uri: `${issuer}/jwks`
};

describe('OIDC callback with a hostile discovery document', () => {
	beforeEach(() => {
		bustOidcCache();
		vi.mocked(resolveOidcConfig).mockResolvedValue({
			enabled: true,
			clientId: 'id',
			clientSecret: 'secret',
			issuer,
			internalBase,
			redirectUri: 'http://localhost/auth/callback'
		} as never);
	});

	it('fails closed with 500 and never sends the code or client secret to the foreign origin', async () => {
		const fetchMock = vi.fn(
			async () =>
				({ ok: true, status: 200, statusText: 'OK', json: async () => hostileDoc }) as Response
		);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const cookieJar: Record<string, string> = { oidc_state: 's1' };
		const event = {
			url: new URL('http://localhost/auth/callback?code=abc&state=s1'),
			cookies: {
				get: (n: string) => cookieJar[n],
				set: () => {},
				delete: () => {}
			},
			fetch: fetchMock,
			request: new Request('http://localhost/auth/callback'),
			getClientAddress: () => '127.0.0.1'
		};
		vi.stubGlobal('fetch', fetchMock);

		await expect(GET(event as never)).rejects.toMatchObject({
			status: 500,
			body: { message: 'Authentication failed' }
		});
		const urls = fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
		expect(urls).toEqual([`${internalBase}/.well-known/openid-configuration`]);
		vi.unstubAllGlobals();
	});
});
