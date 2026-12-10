import { describe, it, expect, vi } from 'vitest';

// Count scrypt calls (the real one still runs): a failed check must always cost exactly one.
const scryptCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('node:crypto', async (orig) => {
	const real = await orig<typeof import('node:crypto')>();
	return {
		...real,
		scrypt: ((...args: Parameters<typeof real.scrypt>) => {
			scryptCalls.n++;
			return (real.scrypt as (...a: unknown[]) => void)(...args);
		}) as typeof real.scrypt
	};
});

import { hashPassword, verifyPassword } from '../../../../src/lib/server/security/password';

describe('password hashing', () => {
	it('verifies a correct password against its own hash', async () => {
		const hash = await hashPassword('correct horse battery staple');
		expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
	});

	it('rejects a wrong password', async () => {
		const hash = await hashPassword('correct horse battery staple');
		expect(await verifyPassword('Tr0ub4dor&3', hash)).toBe(false);
	});

	it('produces a distinct hash per call (random salt)', async () => {
		const a = await hashPassword('same input');
		const b = await hashPassword('same input');
		expect(a).not.toBe(b);
		expect(await verifyPassword('same input', a)).toBe(true);
		expect(await verifyPassword('same input', b)).toBe(true);
	});

	it('rejects malformed stored values without throwing', async () => {
		expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
		expect(await verifyPassword('anything', 'bcrypt:whatever')).toBe(false);
		expect(await verifyPassword('anything', '')).toBe(false);
	});

	it('costs exactly one scrypt for every failure path', async () => {
		const hash = await hashPassword('correct horse battery staple');
		for (const stored of [null, '', 'not-a-hash', 'bcrypt:whatever', hash]) {
			scryptCalls.n = 0;
			expect(await verifyPassword('wrong', stored)).toBe(false);
			expect(scryptCalls.n).toBe(1);
		}
	});
});
