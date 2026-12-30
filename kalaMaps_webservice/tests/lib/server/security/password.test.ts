import { describe, it, expect, vi } from 'vitest';

// Count scrypt calls (the real one still runs): a failed check must always cost exactly one.
const scryptCalls = vi.hoisted(() => ({ n: 0, inFlight: 0, maxInFlight: 0, ns: [] as number[] }));
vi.mock('node:crypto', async (orig) => {
	const real = await orig<typeof import('node:crypto')>();
	return {
		...real,
		scrypt: ((...args: Parameters<typeof real.scrypt>) => {
			scryptCalls.n++;
			scryptCalls.ns.push((args[3] as { N: number }).N);
			scryptCalls.inFlight++;
			scryptCalls.maxInFlight = Math.max(scryptCalls.maxInFlight, scryptCalls.inFlight);
			const cb = args[args.length - 1] as (...a: unknown[]) => void;
			const wrapped = (...r: unknown[]) => {
				scryptCalls.inFlight--;
				cb(...r);
			};
			return (real.scrypt as (...a: unknown[]) => void)(...args.slice(0, -1), wrapped);
		}) as typeof real.scrypt
	};
});

import { scryptSync } from 'node:crypto';
import {
	hashPassword,
	needsRehash,
	verifyPassword
} from '../../../../src/lib/server/security/password';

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

// Real scrypt at N=2^17 (about 0.3 s each, more under a loaded full run): do not rely on the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

/** A hash made the way the app did before N went to 2^17. */
function legacyHash(password: string): string {
	const salt = Buffer.alloc(16, 7);
	const key = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
	return `scrypt:16384:8:1:${salt.toString('base64url')}:${key.toString('base64url')}`;
}

describe('scrypt parameters', () => {
	it('hashes at N=2^17, r=8, p=1', async () => {
		expect(await hashPassword('pw-one')).toMatch(/^scrypt:131072:8:1:/);
	});

	it('still verifies a legacy N=2^14 hash, and flags it for rehash', async () => {
		const legacy = legacyHash('old-password');
		expect(await verifyPassword('old-password', legacy)).toBe(true);
		expect(await verifyPassword('other', legacy)).toBe(false);
		expect(needsRehash(legacy)).toBe(true);
		expect(needsRehash(await hashPassword('x'))).toBe(false);
	});

	it('a failed check on a legacy hash also runs the current-cost dummy, like an unknown name', async () => {
		const legacy = legacyHash('old-password');
		scryptCalls.n = 0;
		scryptCalls.ns = [];
		expect(await verifyPassword('other', legacy)).toBe(false);
		expect(scryptCalls.ns.sort((a, b) => a - b)).toEqual([16384, 131072]);
		scryptCalls.ns = [];
		await verifyPassword('other', null);
		expect(scryptCalls.ns).toEqual([131072]); // the unknown-name path: one scrypt at N=2^17
	});

	it('a legacy check carries its dummy inside one slot, so it leaves the other slot free', async () => {
		const legacy = legacyHash('old-password');
		scryptCalls.inFlight = 0;
		scryptCalls.maxInFlight = 0;
		const results = await Promise.all([
			verifyPassword('other', legacy),
			verifyPassword('other', null) // an unknown name: one slot
		]);
		expect(results).toEqual([false, false]);
		// slot 1: the legacy check and its dummy together; slot 2: the unknown name's dummy.
		// In two slots the legacy check would have queued the other request behind it.
		expect(scryptCalls.maxInFlight).toBe(3);
	}, 20_000);

	it('needsRehash ignores values it cannot parse', () => {
		expect(needsRehash('garbage')).toBe(false);
		expect(needsRehash('bcrypt:1:2:3:4:5')).toBe(false);
	});

	it('refuses stored parameters beyond the memory limit or unparsable, without throwing', async () => {
		const salt = Buffer.alloc(16).toString('base64url');
		const key = Buffer.alloc(64).toString('base64url');
		expect(await verifyPassword('pw', `scrypt:1073741824:8:1:${salt}:${key}`)).toBe(false);
		expect(await verifyPassword('pw', `scrypt:abc:8:1:${salt}:${key}`)).toBe(false);
		expect(await verifyPassword('pw', `scrypt:131072:8:1:${salt}:`)).toBe(false);
	});

	it('runs at most two scrypts at once, dummy included', async () => {
		const hash = await hashPassword('queued');
		scryptCalls.inFlight = 0; // earlier calls refused by OpenSSL never reach their callback
		scryptCalls.maxInFlight = 0;
		const results = await Promise.all([
			verifyPassword('queued', hash),
			verifyPassword('queued', hash),
			verifyPassword('queued', hash),
			verifyPassword('queued', null),
			verifyPassword('nope', hash)
		]);
		expect(results).toEqual([true, true, true, false, false]);
		expect(scryptCalls.maxInFlight).toBe(2);
	});
});
