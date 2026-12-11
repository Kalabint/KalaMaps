import { beforeEach, describe, expect, it } from 'vitest';
import {
	_resetForTests,
	_sizesForTests,
	beginPasswordAttempt,
	cancelPasswordAttempt,
	passwordAttemptOk,
	passwordRetryAfter,
	rateLimit,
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

	it('keys the name exactly as accounts are compared: case matters, a success clears only its own', () => {
		for (let i = 0; i < 5; i++) recordPasswordFailure('a', 'kala');
		expect(passwordRetryAfter('z', 'kala')).toBeGreaterThan(0);
		expect(passwordRetryAfter('z', 'Kala')).toBe(0);
		expect(passwordRetryAfter('z', 'KALA')).toBe(0);
		// a look-alike account's good login must not wipe the target's back-off
		passwordAttemptOk('z', 'KALA');
		expect(passwordRetryAfter('z', 'kala')).toBeGreaterThan(0);
		passwordAttemptOk('z', 'kala');
		expect(passwordRetryAfter('z', 'kala')).toBe(0);
	});

	it('does not merge long names that share their first 100 characters', () => {
		const a = 'x'.repeat(100) + 'a';
		for (let i = 0; i < 5; i++) recordPasswordFailure('a', a);
		expect(passwordRetryAfter('z', a)).toBeGreaterThan(0);
		expect(passwordRetryAfter('z', 'x'.repeat(100) + 'b')).toBe(0);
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

	it('keeps a bounded map under many distinct keys, and keeps the entries it holds', () => {
		const t0 = 1_500_000;
		for (let i = 0; i < 25_000; i++) recordPasswordFailure(`ip${i}`, `user${i}`, t0);
		expect(_sizesForTests().failures).toBeLessThanOrEqual(20_000);
		// entries already held keep counting; none was displaced by the flood
		for (let i = 0; i < 4; i++) recordPasswordFailure('ip0', 'user0', t0);
		expect(passwordRetryAfter('x', 'user0', t0)).toBeGreaterThan(0);
		// once the held entries have idled for a whole window they make room again
		expect(recordPasswordFailure('ip-late', 'user-late', t0 + 16 * 60_000)).toBe(true);
	});
});

describe('cancelPasswordAttempt', () => {
	it('takes back this attempt only, keeping earlier failures of the address and the name', () => {
		const t0 = 6_000_000;
		for (let i = 0; i < 3; i++) recordPasswordFailure('a', 'kala', t0);
		beginPasswordAttempt('a', 'kala', t0); // the 4th
		cancelPasswordAttempt('a', 'kala', t0);
		expect(beginPasswordAttempt('a', 'kala', t0)).toBe(0); // 4th again, still free
		expect(beginPasswordAttempt('a', 'kala', t0)).toBe(0); // 5th
		expect(beginPasswordAttempt('a', 'kala', t0)).toBeGreaterThan(0); // 3 + 2 = 5 failures: blocked
	});

	it('lifts a block that this attempt alone caused', () => {
		const t0 = 7_000_000;
		for (let i = 0; i < 4; i++) recordPasswordFailure('a', 'kala', t0);
		beginPasswordAttempt('a', 'kala', t0); // 5th: back-off starts
		expect(passwordRetryAfter('z', 'kala', t0)).toBeGreaterThan(0);
		cancelPasswordAttempt('a', 'kala', t0);
		expect(passwordRetryAfter('z', 'kala', t0)).toBe(0);
	});
});

describe('flooding with cheap rate counters', () => {
	it('cannot push a blocked username or address out of the limiter', () => {
		const t0 = 3_000_000;
		for (let i = 0; i < 8; i++) recordPasswordFailure('9.9.9.9', 'admin', t0);
		expect(passwordRetryAfter('1.1.1.1', 'admin', t0)).toBeGreaterThan(0);
		for (let i = 0; i < 20_001; i++) rateLimit('account-create', `k${i}`, 5, 60_000, t0);
		expect(passwordRetryAfter('1.1.1.1', 'admin', t0)).toBeGreaterThan(0);
		expect(passwordRetryAfter('9.9.9.9', undefined, t0)).toBe(0); // 8 < 20: only the name
	});

	it('when the back-off map overflows, entries that block nobody go first', () => {
		const t0 = 4_000_000;
		for (let i = 0; i < 8; i++) recordPasswordFailure('9.9.9.9', 'admin', t0);
		for (let i = 0; i < 25_000; i++) recordPasswordFailure(`ip${i}`, `user${i}`, t0);
		expect(passwordRetryAfter('1.1.1.1', 'admin', t0)).toBeGreaterThan(0);
	});
});

describe('cancel at a standing back-off', () => {
	it('drops the block of the cancelled attempt, whatever the name already held', () => {
		const t0 = 6_500_000;
		for (let i = 0; i < 5; i++) recordPasswordFailure('a', 'kala', t0);
		const later = t0 + 16_000; // the 15 s block is over
		expect(passwordRetryAfter('z', 'kala', later)).toBe(0);
		expect(beginPasswordAttempt('a', 'kala', later)).toBe(0); // 6th: arms a 30 s block
		expect(passwordRetryAfter('z', 'kala', later)).toBe(30);
		cancelPasswordAttempt('a', 'kala', later);
		expect(passwordRetryAfter('z', 'kala', later)).toBe(0);
		// the earlier failures still count: the next real failure re-arms the delay
		recordPasswordFailure('a', 'kala', later);
		expect(passwordRetryAfter('z', 'kala', later)).toBe(30);
	});
});

describe('a saturated back-off map', () => {
	/** 20,000 live entries: addresses at their cap, each blocking until t0 + 15 min. */
	const fill = (t0: number) => {
		for (let i = 0; i < 20_000; i++)
			for (let j = 0; j < 20; j++) recordPasswordFailure(`b${i}`, undefined, t0);
	};

	it('refuses a new subject or address rather than counting it nowhere, and stays bounded', () => {
		const t0 = 8_000_000;
		fill(t0);
		expect(beginPasswordAttempt('new-ip', 'login:alice', t0)).toBe(15);
		expect(_sizesForTests().failures).toBe(20_000);
	});

	it('alternating names and rotating addresses never get through uncounted', () => {
		const t0 = 8_500_000;
		fill(t0);
		const waits: number[] = [];
		for (let i = 0; i < 30; i++) {
			waits.push(beginPasswordAttempt('one-ip', i % 2 ? 'login:alice' : 'login:bob', t0));
			waits.push(beginPasswordAttempt(`rot${i % 3}`, undefined, t0));
			waits.push(beginPasswordAttempt(`fresh${i}`, i % 2 ? 'login:alice' : 'login:bob', t0));
		}
		expect(waits.every((w) => w > 0)).toBe(true);
	});

	it('a running block survives a fill of later-ending blocks', () => {
		const t0 = 8_800_000;
		for (let i = 0; i < 8; i++) recordPasswordFailure('9.9.9.9', 'login:admin', t0);
		const wait = passwordRetryAfter('z', 'login:admin', t0);
		expect(wait).toBeGreaterThan(0);
		fill(t0 + 1000); // blocks that end later than admin's
		expect(passwordRetryAfter('z', 'login:admin', t0 + 1000)).toBeGreaterThan(0);
	});

	it('a flood of new names after a lapse does not reset a name at the ceiling', () => {
		const t0 = 9_500_000;
		for (let i = 0; i < 25; i++) recordPasswordFailure('x', 'login:admin', t0); // at the ceiling
		const later = t0 + 16 * 60_000; // the 15 min block has lapsed, the count is still held
		for (let i = 0; i < 25_000; i++) recordPasswordFailure(`ip${i}`, `login:u${i}`, later);
		// the full map cannot count a new address: refused briefly, nothing reset
		expect(beginPasswordAttempt('y', 'login:admin', later)).toBe(15);
		// once room frees up, the name is still at the ceiling, not back at the start
		const muchLater = later + 16 * 60_000;
		expect(beginPasswordAttempt('y', 'login:admin', muchLater)).toBe(0);
		expect(passwordRetryAfter('z', 'login:admin', muchLater)).toBe(15 * 60);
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

describe('beginPasswordAttempt', () => {
	it('counts the attempt in the same call, so the next check already sees it', () => {
		const t0 = 2_000_000;
		// no await between the calls: five admitted attempts, then everyone is held back
		const waits = Array.from({ length: 8 }, () => beginPasswordAttempt('a', 'kala', t0));
		expect(waits.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
		expect(waits.slice(5).every((w) => w > 0)).toBe(true);
	});

	it('stops the address at its cap whatever the usernames', () => {
		const waits = Array.from({ length: 25 }, (_, i) => beginPasswordAttempt('a', `u${i}`));
		expect(waits.filter((w) => w === 0)).toHaveLength(20);
	});

	it('does not count a blocked attempt', () => {
		for (let i = 0; i < 5; i++) beginPasswordAttempt('a', 'kala', 1_000);
		const wait = beginPasswordAttempt('b', 'kala', 1_000);
		expect(wait).toBeGreaterThan(0);
		expect(passwordRetryAfter('b', undefined, 1_000)).toBe(0); // b's address was not charged
	});

	it('a right password takes the count back and clears the name, not the address history', () => {
		for (let i = 0; i < 3; i++) recordPasswordFailure('a', 'kala'); // earlier wrong guesses
		beginPasswordAttempt('a', 'kala');
		passwordAttemptOk('a', 'kala');
		for (let i = 0; i < 16; i++) expect(beginPasswordAttempt('a', `n${i}`)).toBe(0); // 3 + 16 = 19
		expect(beginPasswordAttempt('a', 'n16')).toBe(0); // the 20th counted failure
		expect(beginPasswordAttempt('a', 'n17')).toBeGreaterThan(0);
		expect(passwordRetryAfter('z', 'kala')).toBe(0);
	});

	it('undoing the count that tipped the address over the cap lifts its block', () => {
		for (let i = 0; i < 19; i++) recordPasswordFailure('a');
		expect(beginPasswordAttempt('a')).toBe(0); // the 20th: blocks
		expect(passwordRetryAfter('a')).toBeGreaterThan(0);
		passwordAttemptOk('a');
		expect(passwordRetryAfter('a')).toBe(0);
	});
});
