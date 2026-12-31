import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	readTraccarToken,
	traccarBase,
	testTraccarToken,
	traccarTokenUser,
	probeTraccar
} from '$lib/server/traccarToken';

/** A token shaped as Traccar issues it: [signature length][signature][JSON], base64url. */
function token(data: object, signatureBytes = 71): string {
	const json = Buffer.from(JSON.stringify(data));
	return Buffer.concat([Buffer.from([signatureBytes]), Buffer.alloc(signatureBytes, 7), json]).toString(
		'base64url'
	);
}

describe('readTraccarToken', () => {
	it('reads the expiry and the user of a Traccar-issued token', () => {
		const info = readTraccarToken(token({ i: 42, u: 3, e: '2027-12-01T00:00:00.000+00:00', p: 'ACCESS' }));
		expect(info).toEqual({ expiresAt: new Date('2027-12-01T00:00:00Z'), userId: 3 });
	});

	it('reads a token issued before 6.18, which carries no purpose', () => {
		expect(readTraccarToken(token({ i: 1, u: 9, e: '2026-12-08T10:00:00.000+00:00' }))?.userId).toBe(9);
	});

	it('accepts an expiry given as epoch milliseconds', () => {
		const at = Date.UTC(2027, 0, 1);
		expect(readTraccarToken(token({ i: 1, u: 1, e: at }))?.expiresAt?.getTime()).toBe(at);
	});

	it('returns null for a string that is not a Traccar-issued token', () => {
		// web.serviceAccountToken from traccar.xml is any string, with no expiry in it.
		expect(readTraccarToken('my-static-service-account-token')).toBeNull();
		expect(readTraccarToken('')).toBeNull();
		expect(readTraccarToken('not base64 at all !!')).toBeNull();
		expect(readTraccarToken(Buffer.from('{"u":1}').toString('base64url'))).toBeNull();
	});
});

describe('traccarBase', () => {
	it('drops trailing slashes and the /api suffix', () => {
		expect(traccarBase(' http://traccar_server:8082/api/ ')).toBe('http://traccar_server:8082');
		expect(traccarBase('https://traccar.example')).toBe('https://traccar.example');
	});
});

describe('testTraccarToken', () => {
	afterEach(() => vi.unstubAllGlobals());

	const good = token({ i: 1, u: 2, e: '2030-01-01T00:00:00.000+00:00' });
	/** A fetch that answers per path; a missing path is a network failure. */
	const traccar = (routes: Record<string, { status: number; body?: unknown }>) => {
		const calls: { url: string; auth: string | undefined }[] = [];
		vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
			calls.push({ url, auth: init?.headers?.Authorization });
			const path = new URL(url).pathname;
			const r = routes[path];
			if (!r) throw new TypeError('fetch failed');
			return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
		});
		return calls;
	};

	it('reports version, user, device count and expiry of an accepted token', async () => {
		const calls = traccar({
			'/api/server': { status: 200, body: { version: '6.18.0' } },
			'/api/session': { status: 200, body: { name: 'Service', administrator: true } },
			'/api/devices': { status: 200, body: [{ id: 1 }, { id: 2 }, { id: 3 }] }
		});
		const r = await testTraccarToken('http://traccar:8082/api', good);
		expect(r).toEqual({
			ok: true,
			version: '6.18.0',
			user: { name: 'Service', administrator: true, readonly: false },
			devices: 3,
			expiresAt: '2030-01-01T00:00:00.000Z'
		});
		// The device read carries the token as Bearer, as the loader and the sync do.
		expect(calls.at(-1)).toEqual({ url: 'http://traccar:8082/api/devices', auth: `Bearer ${good}` });
	});

	it('says so when no Traccar answers', async () => {
		traccar({});
		const r = await testTraccarToken('http://nowhere:8082/api', good);
		expect(r.ok).toBe(false);
		expect(r.error).toBe('No Traccar answers at http://nowhere:8082.');
	});

	it('names an expired token as the reason for a rejection', async () => {
		traccar({ '/api/server': { status: 200, body: { version: '6.18.0' } }, '/api/session': { status: 401 } });
		const old = token({ i: 1, u: 2, e: '2020-01-01T00:00:00.000+00:00' });
		const r = await testTraccarToken('http://traccar:8082/api', old);
		expect(r).toMatchObject({ ok: false, error: 'Traccar rejects the token: it has expired.', version: '6.18.0' });
	});

	it('reports a plain rejection for a token that has not expired', async () => {
		traccar({ '/api/server': { status: 200, body: { version: '6.16.0' } }, '/api/session': { status: 401 } });
		expect((await testTraccarToken('http://traccar:8082/api', good)).error).toBe('Traccar rejects the token.');
	});

	it('refuses an address that is not http or https before any request', async () => {
		const calls = traccar({});
		const r = await testTraccarToken('traccar:8082/api', good);
		expect(r.ok).toBe(false);
		expect(calls).toHaveLength(0);
	});
});

describe('traccarTokenUser', () => {
	afterEach(() => vi.unstubAllGlobals());

	/** /session as Traccar answers it: 404 without the token in the address. */
	const session = (status = 200) => {
		const fetch = vi.fn(async (url: string) => {
			const given = new URL(url).searchParams.get('token');
			return new Response(JSON.stringify({ id: 2147483647 }), { status: given ? status : 404 });
		});
		vi.stubGlobal('fetch', fetch);
		return fetch;
	};

	it('reads an issued token without asking Traccar', async () => {
		const fetch = session();
		expect(await traccarTokenUser('http://t/api', token({ u: 3 }))).toBe(3);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('asks with the token in the address for one that says nothing', async () => {
		const fetch = session();
		expect(await traccarTokenUser('http://t/api/', 'static token&1')).toBe(2147483647);
		expect(fetch.mock.calls[0][0]).toBe('http://t/api/session?token=static%20token%261');
	});

	it('is null when Traccar refuses or does not answer', async () => {
		session(401);
		expect(await traccarTokenUser('http://t/api', 'static')).toBeNull();
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('fetch failed');
		});
		expect(await traccarTokenUser('http://t/api', 'static')).toBeNull();
	});
});

describe('probeTraccar', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('finds a Traccar by its public server endpoint and returns the address the API URL is built on', async () => {
		const asked: string[] = [];
		vi.stubGlobal('fetch', async (url: string) => {
			asked.push(url);
			return new Response(JSON.stringify({ version: '6.16.0' }), { status: 200 });
		});
		expect(await probeTraccar('https://traccar.example/api/')).toEqual({
			ok: true,
			base: 'https://traccar.example',
			version: '6.16.0'
		});
		expect(asked).toEqual(['https://traccar.example/api/server']);
	});

	it('says so when nothing answers, and when the answer is not a Traccar', async () => {
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('fetch failed');
		});
		expect(await probeTraccar('http://traccar_server:8082')).toEqual({
			ok: false,
			base: 'http://traccar_server:8082',
			error: 'No Traccar answers at http://traccar_server:8082.'
		});
		vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
		expect((await probeTraccar('http://other:80')).error).toBe(
			'http://other:80 answered 404 to /api/server.'
		);
	});
});
