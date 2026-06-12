import { describe, it, expect } from 'vitest';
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
});
