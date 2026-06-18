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
		const doc = await getOidcDiscovery('http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			'http://traccar_server:8082/.well-known/openid-configuration'
		);
		expect(doc.token_endpoint).toBe('http://traccar_server:8082/token');
	});

	it('does NOT re-fetch on a second call with the same base (cached)', async () => {
		const first = await getOidcDiscovery('http://traccar_server:8082');
		const second = await getOidcDiscovery('http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// Same cached object handed back both times.
		expect(second).toBe(first);
	});

	it('re-fetches after bustOidcCache()', async () => {
		await getOidcDiscovery('http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(1);

		bustOidcCache();

		await getOidcDiscovery('http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('caches per base — a different base triggers its own fetch', async () => {
		await getOidcDiscovery('http://traccar_server:8082');
		await getOidcDiscovery('http://other_idp:9000');
		expect(fetchMock).toHaveBeenCalledTimes(2);
		// The first base stays cached after the second base is fetched.
		await getOidcDiscovery('http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('throws and does not cache when discovery returns a non-ok response', async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 404,
			statusText: 'Not Found',
			json: async () => ({})
		} as unknown as Response);

		await expect(getOidcDiscovery('http://traccar_server:8082')).rejects.toThrow(
			/OIDC discovery failed: 404/
		);

		// A failed fetch must not poison the cache — the next call retries.
		await getOidcDiscovery('http://traccar_server:8082');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
