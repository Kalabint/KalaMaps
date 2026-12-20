import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getOidcDiscovery, bustOidcCache } from '../../../../src/lib/server/config';

// Minimal OIDC discovery document the fetch mock hands back.
function discoveryDoc(issuer: string) {
	return {
		issuer,
		authorization_endpoint: `${issuer}/auth`,
		token_endpoint: `${issuer}/token`,
		userinfo_endpoint: `${issuer}/userinfo`,
		jwks_uri: `${issuer}/jwks`
	};
}

function okResponse(issuer: string) {
	return {
		ok: true,
		status: 200,
		statusText: 'OK',
		json: async () => discoveryDoc(issuer)
	} as unknown as Response;
}

describe('getOidcDiscovery caching + bustOidcCache', () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		// Clear the module-level cache so each test starts cold.
		bustOidcCache();
		fetchMock = vi.fn(async (url: string) => {
			const base = String(url).replace('/.well-known/openid-configuration', '');
			return okResponse(base);
		});
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		bustOidcCache();
	});

	it('fetches the discovery doc from the internal base on first call', async () => {
		const doc = await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			'http://traccar_server:8082/.well-known/openid-configuration',
			expect.anything()
		);
		expect(doc.token_endpoint).toBe('http://traccar_server:8082/token');
	});

	it('does NOT re-fetch on a second call with the same base (cached)', async () => {
		const first = await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		const second = await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// Same cached object handed back both times.
		expect(second).toBe(first);
	});

	it('re-fetches after bustOidcCache()', async () => {
		await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(1);

		bustOidcCache();

		await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('caches per base — a different base triggers its own fetch', async () => {
		await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		await getOidcDiscovery('http://other_idp:9000', 'http://other_idp:9000');
		expect(fetchMock).toHaveBeenCalledTimes(2);
		// The first base stays cached after the second base is fetched.
		await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('throws and does not cache when discovery returns a non-ok response', async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 404,
			statusText: 'Not Found',
			json: async () => ({})
		} as unknown as Response);

		await expect(getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082')).rejects.toThrow(
			/OIDC discovery failed: 404/
		);

		// A failed fetch must not poison the cache — the next call retries.
		await getOidcDiscovery('http://traccar_server:8082', 'http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

describe('getOidcDiscovery validation', () => {
	const base = 'http://traccar_server:8082';
	const issuer = 'https://traccar.example.org';
	let fetchMock: ReturnType<typeof vi.fn>;

	// The internal base differs from the issuer, as in compose; the document speaks the issuer.
	function serve(patch: Record<string, unknown>) {
		fetchMock = vi.fn(
			async () =>
				({
					ok: true,
					status: 200,
					statusText: 'OK',
					json: async () => ({ ...discoveryDoc(issuer), ...patch })
				}) as unknown as Response
		);
		vi.stubGlobal('fetch', fetchMock);
	}

	beforeEach(() => bustOidcCache());
	afterEach(() => {
		vi.unstubAllGlobals();
		bustOidcCache();
	});

	it('accepts a document whose issuer and endpoints match the configured issuer', async () => {
		serve({});
		const doc = await getOidcDiscovery(base, issuer);
		expect(doc.token_endpoint).toBe(`${issuer}/token`);
	});

	it('treats a trailing slash on either issuer as equal', async () => {
		serve({ issuer: `${issuer}/` });
		await expect(getOidcDiscovery(base, issuer)).resolves.toBeTruthy();
		bustOidcCache();
		serve({});
		await expect(getOidcDiscovery(base, `${issuer}/`)).resolves.toBeTruthy();
	});

	it.each([
		['issuer differs', { issuer: 'https://evil.example.net' }],
		['issuer missing', { issuer: undefined }],
		['token_endpoint on another origin', { token_endpoint: 'https://evil.example.net/token' }],
		['userinfo_endpoint on another origin', { userinfo_endpoint: 'https://evil.example.net/u' }],
		['authorization_endpoint on another origin', { authorization_endpoint: 'https://evil.example.net/a' }],
		['a different scheme counts as another origin', { token_endpoint: 'http://traccar.example.org/token' }],
		['endpoint is not a URL', { token_endpoint: 'not a url' }],
		['endpoint missing', { userinfo_endpoint: undefined }],
		['endpoint is not a string', { token_endpoint: 42 }],
		['javascript: endpoint', { authorization_endpoint: 'javascript:alert(1)' }]
	])('rejects a document where %s, and does not cache it', async (_name, patch) => {
		serve(patch);
		await expect(getOidcDiscovery(base, issuer)).rejects.toThrow(/OIDC discovery rejected/);
		await expect(getOidcDiscovery(base, issuer)).rejects.toThrow(/OIDC discovery rejected/);
		expect(fetchMock).toHaveBeenCalledTimes(2); // refetched: the refusal was not cached
	});
});
