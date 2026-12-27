import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	clientAddress,
	clientKey,
	isHttps,
	limitKey,
	requestHost,
	requestOrigin
} from '../../../../src/lib/server/security/requestIdentity';

function ev(peer: string | null, headers: Record<string, string> = {}) {
	return {
		request: new Request('http://192.0.2.10:27155/x', { headers }),
		getClientAddress: () => {
			if (peer === null) throw new Error('no address');
			return peer;
		}
	};
}

afterEach(() => vi.unstubAllEnvs());

describe('with no trusted proxies', () => {
	it('uses the socket peer and ignores forwarded headers', () => {
		const e = ev('192.168.1.5', { 'x-forwarded-for': '1.2.3.4', 'x-forwarded-proto': 'https' });
		expect(clientAddress(e)).toBe('192.168.1.5');
		expect(isHttps(e)).toBe(false);
	});

	it('survives a runtime that cannot give an address', () => {
		expect(clientAddress(ev(null))).toBe('');
		expect(isHttps(ev(null, { 'x-forwarded-proto': 'https' }))).toBe(false);
	});
});

describe('isHttps on a TLS socket (USE_HTTPS)', () => {
	const tls = (encrypted: boolean) => ({ req: { socket: { encrypted } } });

	it('is true for an encrypted socket with no proxy involved', () => {
		expect(isHttps({ ...ev('192.168.1.5'), platform: tls(true) })).toBe(true);
		expect(isHttps({ ...ev('192.168.1.5'), platform: tls(false) })).toBe(false);
		expect(isHttps({ ...ev('192.168.1.5'), platform: undefined })).toBe(false);
	});

	it('does not let an untrusted peer claim https, nor a plain socket show it', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		const fwd = { 'x-forwarded-proto': 'https' };
		expect(isHttps({ ...ev('192.168.1.5', fwd), platform: tls(false) })).toBe(false);
	});

	it('a trusted proxy that reports http wins over its own TLS hop to the app', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		const e = { ...ev('10.0.0.1', { 'x-forwarded-proto': 'http' }), platform: tls(true) };
		expect(isHttps(e)).toBe(false);
		expect(isHttps({ ...ev('10.0.0.1'), platform: tls(true) })).toBe(true);
	});
});

describe('a malformed KM_TRUSTED_PROXIES entry', () => {
	const forged = { 'x-forwarded-for': '2001:db8:1::1', 'x-forwarded-proto': 'https' };

	it.each(['192.0.2.5/', '192.0.2.5/0', '/16', '192.0.2.5/x', '::ffff:192.0.2.5/32',
		'::ffff:10.0.0.0/8',
		'0:0:0:0:0:ffff:192.0.2.5/32',
		'0::ffff:192.0.2.5/32',
		'::0:ffff:192.0.2.5/32',
		'::ffff:c000:205/32',
		'::FFFF:C000:205/32',
		'::ffff:c000:0205/32',
		'0000:0000:0000:0000:0000:ffff:c000:0205/48',
		'::192.0.2.5/32',
		'::/64',
		'::/0'
	])(
		'%s trusts nobody: a direct client cannot forge its address or scheme',
		(spec) => {
			vi.stubEnv('KM_TRUSTED_PROXIES', spec);
			const e = ev('192.168.1.77', forged);
			expect(clientAddress(e)).toBe('192.168.1.77');
			expect(isHttps(e)).toBe(false);
		}
	);

	it('does not throw, and does not drop the valid entries beside it', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '192.0.2.5, 172.18.0.0/33, 10.2.0.0/16x');
		expect(() => clientAddress(ev('192.0.2.5', forged))).not.toThrow();
		expect(clientAddress(ev('192.0.2.5', { 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
		expect(clientAddress(ev('172.18.0.9', { 'x-forwarded-for': '203.0.113.7' }))).toBe('172.18.0.9');
	});

	it('reads a mapped host entry and a mapped /120 as their IPv4 forms', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '::ffff:192.0.2.5, ::ffff:10.2.0.0/120');
		expect(clientAddress(ev('192.0.2.5', { 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
		expect(clientAddress(ev('10.2.0.77', { 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
		expect(clientAddress(ev('10.2.1.77', { 'x-forwarded-for': '203.0.113.7' }))).toBe('10.2.1.77');
	});
});

describe('with KM_TRUSTED_PROXIES', () => {
	it('reads the right-most untrusted X-Forwarded-For entry from a trusted peer', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.0/8, 172.18.0.2');
		const e = ev('10.9.9.9', { 'x-forwarded-for': '6.6.6.6, 203.0.113.7, 172.18.0.2' });
		expect(clientAddress(e)).toBe('203.0.113.7');
	});

	it('ignores forwarded headers from an untrusted peer', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.0/8');
		const e = ev('192.168.1.5', { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' });
		expect(clientAddress(e)).toBe('192.168.1.5');
		expect(isHttps(e)).toBe(false);
	});

	it('falls back to the peer when the chain is empty, all trusted or malformed', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.0/8');
		expect(clientAddress(ev('10.0.0.1'))).toBe('10.0.0.1');
		expect(clientAddress(ev('10.0.0.1', { 'x-forwarded-for': '10.0.0.5' }))).toBe('10.0.0.1');
		expect(clientAddress(ev('10.0.0.1', { 'x-forwarded-for': 'garbage' }))).toBe('10.0.0.1');
	});

	it('matches an IPv4-mapped peer and an IPv6 CIDR', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1,fd00::/8');
		expect(clientAddress(ev('::ffff:10.0.0.1', { 'x-forwarded-for': '203.0.113.7' }))).toBe(
			'203.0.113.7'
		);
		expect(clientAddress(ev('fd12::5', { 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
	});

	it('is https only for a trusted peer that says so', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		expect(isHttps(ev('10.0.0.1', { 'x-forwarded-proto': 'https' }))).toBe(true);
		expect(isHttps(ev('10.0.0.1', { 'x-forwarded-proto': 'http' }))).toBe(false);
		expect(isHttps(ev('10.0.0.1'))).toBe(false);
		expect(isHttps(ev('10.0.0.2', { 'x-forwarded-proto': 'https' }))).toBe(false);
	});

	it('takes the host from X-Forwarded-Host only via a trusted peer', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		const h = { host: 'internal:3000', 'x-forwarded-host': 'Maps.Example.org' };
		expect(requestHost(ev('10.0.0.1', h))).toBe('maps.example.org');
		expect(requestHost(ev('10.0.0.2', h))).toBe('internal:3000');
	});

	it('skips unparsable entries in the list', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', 'nonsense, 10.0.0.1');
		expect(clientAddress(ev('10.0.0.1', { 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
	});
});

describe('limitKey', () => {
	it('keeps IPv4 and cuts IPv6 to its /64', () => {
		expect(limitKey('192.168.1.5')).toBe('192.168.1.5');
		expect(limitKey('::ffff:192.168.1.5')).toBe('192.168.1.5');
		expect(limitKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(limitKey('2001:db8:1:2::1'));
		expect(limitKey('2001:db8:1:2::1')).not.toBe(limitKey('2001:db8:1:3::1'));
		expect(limitKey('')).toBe('unknown');
	});

	it('clientKey applies it to the resolved client', () => {
		expect(clientKey(ev('2001:db8:1:2::9'))).toBe(limitKey('2001:db8:1:2::1'));
	});
});

describe('requestOrigin', () => {
	const at = (peer: string, headers: Record<string, string>) =>
		ev(peer, { host: '192.0.2.10:27155', ...headers });

	it('is http on a plain-http server, with or without an Origin header', () => {
		expect(requestOrigin(at('192.168.1.5', {}))).toBe('http://192.0.2.10:27155');
		expect(requestOrigin(at('192.168.1.5', { origin: 'http://192.0.2.10:27155' }))).toBe(
			'http://192.0.2.10:27155'
		);
		expect(requestOrigin(at('192.168.1.5', { origin: 'null' }))).toBe('http://192.0.2.10:27155');
	});

	it('is https through a trusted proxy, by its headers or by the Origin', () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.1');
		const fwd = { 'x-forwarded-host': 'maps.example.org', 'x-forwarded-proto': 'https' };
		expect(requestOrigin(at('10.0.0.1', fwd))).toBe('https://maps.example.org');
		expect(
			requestOrigin(
				at('10.0.0.1', {
					'x-forwarded-host': 'maps.example.org',
					origin: 'https://maps.example.org'
				})
			)
		).toBe('https://maps.example.org');
	});

	it('takes nothing from a foreign Origin', () => {
		expect(requestOrigin(at('192.168.1.5', { origin: 'https://evil.example.org' }))).toBe(
			'http://192.0.2.10:27155'
		);
	});
});
