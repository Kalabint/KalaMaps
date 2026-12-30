import { describe, it, expect } from 'vitest';
import {
	MAX_SESSION_COOKIES,
	sessionCandidates,
	sessionCookieName
} from '../../../src/lib/shared/cookies';

const c = (name: string, value = `v-${name}`) => ({ name, value });

describe('sessionCookieName', () => {
	it('holds the port of the address, when it has one', () => {
		expect(sessionCookieName('192.0.2.10:27331')).toBe('km_session_27331');
		expect(sessionCookieName('[2001:db8::1]:8080')).toBe('km_session_8080');
		expect(sessionCookieName('maps.example.org')).toBe('km_session');
		expect(sessionCookieName('[2001:db8::1]')).toBe('km_session');
		expect(sessionCookieName(undefined)).toBe('km_session');
	});
});

describe('sessionCandidates', () => {
	it('takes every session cookie name, the one of this port first', () => {
		const jar = [c('km_session'), c('other'), c('km_session_1'), c('km_session_2')];
		expect(sessionCandidates(jar, 'h:2').map((x) => x.name)).toEqual([
			'km_session_2',
			'km_session',
			'km_session_1'
		]);
	});

	it('ignores empty values and look-alike names', () => {
		const jar = [c('km_session', ''), c('km_session_x'), c('km_session_123456'), c('xkm_session')];
		expect(sessionCandidates(jar, 'h')).toEqual([]);
	});

	it('looks at ten at most, never dropping the one of this port', () => {
		const jar = Array.from({ length: 14 }, (_, i) => c(`km_session_${i + 1}`));
		const got = sessionCandidates(jar, 'h:14');
		expect(got).toHaveLength(MAX_SESSION_COOKIES);
		expect(got[0].name).toBe('km_session_14');
	});
});
