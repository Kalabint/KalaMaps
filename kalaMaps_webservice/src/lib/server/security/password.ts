import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
	password: string,
	salt: Buffer,
	keylen: number,
	options: { N: number; r: number; p: number }
) => Promise<Buffer>;

// Node's built-in scrypt — no native dependency needed.
const N = 16384;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P });
	return `scrypt:${N}:${R}:${P}:${salt.toString('base64url')}:${key.toString('base64url')}`;
}

// Salt for the stand-in hash below; any fixed value does, the result is thrown away.
const DUMMY_SALT = Buffer.alloc(16);

// A missing or malformed stored hash still costs one scrypt at the current parameters, so a
// failed login takes the same time whether or not the account exists or has a usable hash.
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
	const parts = stored?.split(':') ?? [];
	if (parts.length !== 6 || parts[0] !== 'scrypt') {
		await scrypt(password, DUMMY_SALT, KEY_LENGTH, { N, r: R, p: P });
		return false;
	}
	const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
	const salt = Buffer.from(saltB64, 'base64url');
	const expected = Buffer.from(hashB64, 'base64url');
	const key = await scrypt(password, salt, expected.length, {
		N: parseInt(nStr),
		r: parseInt(rStr),
		p: parseInt(pStr)
	});
	return timingSafeEqual(key, expected);
}
