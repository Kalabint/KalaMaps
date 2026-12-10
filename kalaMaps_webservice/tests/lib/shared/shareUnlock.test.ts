import { describe, it, expect } from 'vitest';
import {
	shareUnlockCookieName,
	shareUnlockValid,
	shareUnlockValue
} from '../../../src/lib/shared/shareUnlock';

describe('share unlock cookie', () => {
	it('is named per link and does not contain the token', () => {
		const a = shareUnlockCookieName('token-a');
		expect(a).toMatch(/^kmsh_[0-9a-f]{16}$/);
		expect(a).not.toContain('token-a');
		expect(shareUnlockCookieName('token-b')).not.toBe(a);
	});

	it('validates for its own link and secret hash only', () => {
		const v = shareUnlockValue('tok', 'hash-1');
		expect(shareUnlockValid('tok', 'hash-1', v)).toBe(true);
		expect(shareUnlockValid('other', 'hash-1', v)).toBe(false);
		// a changed or cleared-and-reset secret has a new hash: old cookies die
		expect(shareUnlockValid('tok', 'hash-2', v)).toBe(false);
		expect(shareUnlockValid('tok', 'hash-1', undefined)).toBe(false);
		expect(shareUnlockValid('tok', 'hash-1', 'garbage')).toBe(false);
		expect(shareUnlockValid('tok', 'hash-1', '')).toBe(false);
	});
});
