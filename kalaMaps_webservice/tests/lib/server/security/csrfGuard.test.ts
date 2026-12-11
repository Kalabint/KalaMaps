import { afterEach, describe, expect, it, vi } from 'vitest';
import { isCrossSiteForm } from '../../../../src/lib/server/security/csrfGuard';

function ev(
	headers: Record<string, string>,
	{
		method = 'POST',
		peer = '192.168.1.5',
		typeless = false,
		path = '/?/login'
	}: { method?: string; peer?: string; typeless?: boolean; path?: string } = {}
) {
	return {
		request: new Request('http://192.0.2.10:27155' + path, {
			method,
			headers,
			// a string body makes Request label itself text/plain; bytes leave no Content-Type
			body: method === 'GET' ? undefined : typeless ? new Uint8Array([1]) : 'a=b'
		}),
		getClientAddress: () => peer
	};
}

const FORM = 'application/x-www-form-urlencoded';

afterEach(() => vi.unstubAllEnvs());

describe('isCrossSiteForm, direct access', () => {
	it('lets a same-host form post through, port included', () => {
		expect(
			isCrossSiteForm(
				ev({ host: '192.0.2.10:27155', origin: 'http://192.0.2.10:27155', 'content-type': FORM })
			)
		).toBe(false);
	});

	it('refuses another port on the same IP', () => {
		expect(
			isCrossSiteForm(
				ev({ host: '192.0.2.10:27155', origin: 'http://192.0.2.10:8080', 'content-type': FORM })
			)
		).toBe(true);
	});

	it.each(['application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/plain'])(
		'checks %s',
		(type) => {
			expect(
				isCrossSiteForm(
					ev({ host: 'a:1', origin: 'http://evil.example', 'content-type': type })
				)
			).toBe(true);
		}
	);

	it('refuses a form post with no or unparsable Origin', () => {
		expect(isCrossSiteForm(ev({ host: 'a:1', 'content-type': FORM }))).toBe(true);
		expect(isCrossSiteForm(ev({ host: 'a:1', origin: 'null', 'content-type': FORM }))).toBe(true);
	});

	it('checks a request with no Content-Type like a form (sendBeacon / no-cors fetch)', () => {
		const same = { host: 'a:1', origin: 'http://a:1' };
		const req = ev({ host: 'a:1', origin: 'http://192.0.2.10:8080' }, { typeless: true });
		expect(req.request.headers.has('content-type')).toBe(false);
		expect(isCrossSiteForm(req)).toBe(true);
		expect(isCrossSiteForm(ev({ host: 'a:1' }, { typeless: true }))).toBe(true);
		expect(isCrossSiteForm(ev(same, { typeless: true }))).toBe(false);
		expect(isCrossSiteForm(ev({ host: 'a:1', origin: 'http://evil.example' }, { typeless: true, method: 'PUT' }))).toBe(true);
	});

	it.each(['text/ping', 'application/csp-report', 'application/octet-stream', 'text/html'])(
		'checks %s: <a ping> and report beacons need no preflight',
		(type) => {
			const base = { host: '192.0.2.10:27155', 'content-type': type };
			expect(isCrossSiteForm(ev({ ...base, origin: 'http://192.0.2.10:8080' }))).toBe(true);
			expect(isCrossSiteForm(ev(base))).toBe(true);
			expect(isCrossSiteForm(ev({ ...base, origin: 'http://192.0.2.10:27155' }))).toBe(false);
		}
	);

	it('lets only a Bearer Authorization skip the check', () => {
		const bad = { host: 'a:1', origin: 'http://evil.example', 'content-type': 'text/ping' };
		expect(isCrossSiteForm(ev({ ...bad, authorization: 'Bearer x' }))).toBe(false);
		expect(isCrossSiteForm(ev({ ...bad, authorization: 'Basic eDp5' }))).toBe(true);
		expect(isCrossSiteForm(ev({ ...bad, authorization: 'Negotiate abc' }))).toBe(true);
	});

	it('leaves JSON, GET and other non-form requests alone', () => {
		const bad = { host: 'a:1', origin: 'http://evil.example' };
		expect(isCrossSiteForm(ev({ ...bad, 'content-type': 'application/json' }))).toBe(false);
		expect(isCrossSiteForm(ev({ ...bad, authorization: 'Bearer x' }))).toBe(false);
		expect(isCrossSiteForm(ev({ ...bad, 'content-type': FORM }, { method: 'GET' }))).toBe(false);
	});

	it('ignores X-Forwarded-Host from an untrusted peer', () => {
		expect(
			isCrossSiteForm(
				ev({
					host: 'a:1',
					'x-forwarded-host': 'evil.example',
					origin: 'http://evil.example',
					'content-type': FORM
				})
			)
		).toBe(true);
	});
});

describe('isCrossSiteForm, behind a trusted proxy', () => {
	it('compares against X-Forwarded-Host', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		const h = {
			host: 'kalamaps_webservice:3000',
			'x-forwarded-host': 'maps.example.org',
			'content-type': FORM
		};
		expect(
			isCrossSiteForm(ev({ ...h, origin: 'https://maps.example.org' }, { peer: '10.0.0.1' }))
		).toBe(false);
		expect(
			isCrossSiteForm(ev({ ...h, origin: 'https://evil.example' }, { peer: '10.0.0.1' }))
		).toBe(true);
	});

	it('falls back to Host when the proxy sends no X-Forwarded-Host', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		expect(
			isCrossSiteForm(
				ev(
					{ host: 'maps.example.org', origin: 'https://maps.example.org', 'content-type': FORM },
					{ peer: '10.0.0.1' }
				)
			)
		).toBe(false);
	});
});

describe('isCrossSiteForm, /api/osmand', () => {
	it('lets a phone app form or query post through without an Origin, on that path only', () => {
		const h = { host: 'a:1', 'content-type': FORM };
		expect(isCrossSiteForm(ev(h, { path: '/api/osmand' }))).toBe(false);
		expect(isCrossSiteForm(ev(h, { path: '/api/osmand?id=1&lat=1&lon=2' }))).toBe(false);
		expect(isCrossSiteForm(ev({ host: 'a:1' }, { path: '/api/osmand', typeless: true }))).toBe(
			false
		);
		expect(isCrossSiteForm(ev(h, { path: '/api/osmand/' }))).toBe(false);
		expect(isCrossSiteForm(ev(h, { path: '/api/osmand//' }))).toBe(true);
		expect(isCrossSiteForm(ev(h, { path: '/api/osmand2' }))).toBe(true);
		expect(isCrossSiteForm(ev(h, { path: '/api/devices' }))).toBe(true);
	});
});
