import { beforeEach, describe, expect, it } from 'vitest';
import {
	_resetForTests,
	passwordRetryAfter,
	rateLimit,
	recordLoginSuccess,
	recordPasswordFailure
} from '../../../../src/lib/server/security/rateLimiter';

beforeEach(_resetForTests);

describe('per-username back-off', () => {
	it('starts after five failures, rises, and is capped without a hard lock', () => {
		const t0 = 1_000_000;
		for (let i = 0; i < 4; i++) recordPasswordFailure('a', 'kala', t0);
		expect(passwordRetryAfter('b', 'kala', t0)).toBe(0);
		recordPasswordFailure('a', 'kala', t0);
		expect(passwordRetryAfter('b', 'kala', t0)).toBe(15);
		recordPasswordFailure('a', 'kala', t0 + 16_000);
		expect(passwordRetryAfter('b', 'kala', t0 + 16_000)).toBe(30);
		for (let i = 0; i < 20; i++) recordPasswordFailure('a', 'kala', t0 + 100_000);
		expect(passwordRetryAfter('b', 'kala', t0 + 100_000)).toBe(15 * 60);
		// it ends, and an hour of quiet forgets the count
		expect(passwordRetryAfter('b', 'kala', t0 + 100_000 + 15 * 60_000)).toBe(0);
	});

	it('is case-insensitive, counts unknown names alike, and a success clears it', () => {
		for (let i = 0; i < 5; i++) recordPasswordFailure('a', i % 2 ? 'Kala' : 'kala');
		expect(passwordRetryAfter('z', ' KALA ')).toBeGreaterThan(0);
		recordLoginSuccess('kala');
		expect(passwordRetryAfter('z', 'kala')).toBe(0);
	});
});

describe('per-address failure cap', () => {
	it('blocks at 20 failures for the window, any username', () => {
		const t0 = 5_000_000;
		for (let i = 0; i < 19; i++) recordPasswordFailure('1.1.1.1', `u${i}`, t0);
		expect(passwordRetryAfter('1.1.1.1', 'new', t0)).toBe(0);
		recordPasswordFailure('1.1.1.1', 'u19', t0);
		expect(passwordRetryAfter('1.1.1.1', 'new', t0)).toBe(15 * 60);
		expect(passwordRetryAfter('2.2.2.2', 'new', t0)).toBe(0);
		expect(passwordRetryAfter('1.1.1.1', 'new', t0 + 15 * 60_000)).toBe(0);
	});

	it('keeps a bounded map under many distinct keys', () => {
		for (let i = 0; i < 25_000; i++) recordPasswordFailure(`ip${i}`, `user${i}`);
		// the oldest keys were evicted, the newest are still tracked
		for (let i = 0; i < 5; i++) recordPasswordFailure('ip24999', 'user24999');
		expect(passwordRetryAfter('x', 'user24999')).toBeGreaterThan(0);
		expect(passwordRetryAfter('ip0', 'user0')).toBe(0);
	});
});

describe('rateLimit', () => {
	it('allows max calls per window, then reports the wait, per scope and address', () => {
		const t0 = 9_000_000;
		for (let i = 0; i < 3; i++) expect(rateLimit('s', 'a', 3, 60_000, t0)).toBe(0);
		expect(rateLimit('s', 'a', 3, 60_000, t0 + 10_000)).toBe(50);
		expect(rateLimit('s', 'b', 3, 60_000, t0)).toBe(0);
		expect(rateLimit('other', 'a', 3, 60_000, t0)).toBe(0);
		expect(rateLimit('s', 'a', 3, 60_000, t0 + 60_000)).toBe(0);
	});
});
