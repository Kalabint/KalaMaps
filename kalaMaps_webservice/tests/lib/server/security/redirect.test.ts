import { describe, it, expect } from 'vitest';
import { isValidRedirectPath } from '$lib/server/security/redirect';

// isValidRedirectPath is the open-redirect gate for every post-login destination
// (oidc start, callback, local login ?redirect=). Only relative in-app paths pass.

describe('isValidRedirectPath', () => {
	it('accepts relative in-app paths', () => {
		expect(isValidRedirectPath('/map')).toBe(true);
		expect(isValidRedirectPath('/settings/devices?tab=1')).toBe(true);
		expect(isValidRedirectPath('/')).toBe(true);
	});

	it('rejects null / non-slash / empty', () => {
		expect(isValidRedirectPath(null)).toBe(false);
		expect(isValidRedirectPath('')).toBe(false);
		expect(isValidRedirectPath('map')).toBe(false);
		expect(isValidRedirectPath('https://evil.com')).toBe(false);
	});

	it('rejects protocol-relative //host', () => {
		expect(isValidRedirectPath('//evil.com')).toBe(false);
		expect(isValidRedirectPath('//evil.com/path')).toBe(false);
	});

	it('rejects a leading /scheme: path', () => {
		expect(isValidRedirectPath('/javascript:alert(1)')).toBe(false);
		expect(isValidRedirectPath('/data:text/html,x')).toBe(false);
	});

	it('rejects backslash smuggling (WHATWG treats \\ as / in the authority)', () => {
		// browsers resolve Location: /\evil.com as //evil.com -> http://evil.com
		expect(isValidRedirectPath('/\\evil.com')).toBe(false);
		expect(isValidRedirectPath('/\\/evil.com')).toBe(false);
		expect(isValidRedirectPath('/\\\\evil.com')).toBe(false);
		expect(isValidRedirectPath('/path\\..\\x')).toBe(false);
	});

	it('rejects control characters and spaces (the URL parser strips tab/CR/LF)', () => {
		for (const p of ['/\t/evil.com', '/\n/evil.com', '/\r/evil.com', '/ /evil.com', '/map\n', '/\x00x'])
			expect(isValidRedirectPath(p)).toBe(false);
		expect(isValidRedirectPath('/map?q=a%20b%09c')).toBe(true);
	});
});
