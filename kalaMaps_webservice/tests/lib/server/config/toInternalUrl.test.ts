import { describe, it, expect } from 'vitest';
import { toInternalUrl } from '../../../../src/lib/server/config';

describe('toInternalUrl', () => {
	it('rewrites protocol+host when the url origin equals the issuer origin', () => {
		expect(
			toInternalUrl(
				'https://traccar.example/oauth/token',
				'https://traccar.example',
				'http://traccar_server:8082'
			)
		).toBe('http://traccar_server:8082/oauth/token');
	});

	it('preserves path, query and fragment while swapping the host', () => {
		expect(
			toInternalUrl(
				'https://traccar.example/realms/x/protocol/openid-connect/userinfo?foo=bar#frag',
				'https://traccar.example',
				'http://traccar_server:8082'
			)
		).toBe('http://traccar_server:8082/realms/x/protocol/openid-connect/userinfo?foo=bar#frag');
	});

	it('matches origin including port — issuer with a port rewrites only same-port urls', () => {
		expect(
			toInternalUrl(
				'https://traccar.example:8443/token',
				'https://traccar.example:8443',
				'http://traccar_server:8082'
			)
		).toBe('http://traccar_server:8082/token');
	});

	it('does NOT rewrite when the issuer appears only in the path of a different-origin url', () => {
		const url = 'https://attacker.example/redirect?to=https://traccar.example/token';
		expect(toInternalUrl(url, 'https://traccar.example', 'http://traccar_server:8082')).toBe(url);
	});

	it('does NOT rewrite a different-origin url even when host substring matches', () => {
		// origin differs (sub-domain), so no rewrite despite the shared "traccar.example" substring
		const url = 'https://evil-traccar.example/token';
		expect(toInternalUrl(url, 'https://traccar.example', 'http://traccar_server:8082')).toBe(url);
	});

	it('does NOT rewrite when only the scheme differs (origin includes scheme)', () => {
		const url = 'http://traccar.example/token';
		expect(toInternalUrl(url, 'https://traccar.example', 'http://traccar_server:8082')).toBe(url);
	});

	it('returns the input unchanged on a malformed url', () => {
		expect(toInternalUrl('not a url', 'https://traccar.example', 'http://traccar_server:8082')).toBe(
			'not a url'
		);
	});

	it('returns the input unchanged when issuer is empty', () => {
		const url = 'https://traccar.example/token';
		expect(toInternalUrl(url, '', 'http://traccar_server:8082')).toBe(url);
	});

	it('returns the input unchanged when internalBase is empty', () => {
		const url = 'https://traccar.example/token';
		expect(toInternalUrl(url, 'https://traccar.example', '')).toBe(url);
	});

	it('returns the input unchanged when the issuer itself is malformed', () => {
		const url = 'https://traccar.example/token';
		expect(toInternalUrl(url, 'http://[bad', 'http://traccar_server:8082')).toBe(url);
	});
});
