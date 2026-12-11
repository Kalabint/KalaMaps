import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

type ScryptOptions = { N: number; r: number; p: number; maxmem: number };
const scryptRaw = promisify(scryptCb) as (
	password: string,
	salt: Buffer,
	keylen: number,
	options: ScryptOptions
) => Promise<Buffer>;

// Node's built-in scrypt: no native dependency needed. N = 2^17, r = 8 needs 128 MiB per
// hash. OWASP's minimum for scrypt is N = 2^17, r = 8, p = 1.
const N = 131072;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
// OpenSSL counts 128*r*(N+2) + 128*r*p bytes, a little above 128 MiB for these
// parameters, so the limit must be strictly above 128 MiB (exactly 128 MiB is refused).
// One fixed limit also caps what a stored row can ask for: a hash whose N*r needs more
// than this is refused (verifyPassword answers false) instead of allocating it.
const MAXMEM = 256 * 1024 * 1024;

// At most this many scrypts run at once, whoever asked (login, register, setup, own
// password, admin user forms, the timing dummy): each holds ~128 MiB and a libuv
// thread, which heat-block zlib shares, and the container has no memory cap.
const MAX_CONCURRENT = 2;
let running = 0;
const waiting: Array<() => void> = [];

async function scrypt(
	password: string,
	salt: Buffer,
	keylen: number,
	o: Omit<ScryptOptions, 'maxmem'>,
	pad = false
) {
	if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
	else running++;
	try {
		// `pad`: the dummy's cost runs inside this same slot (an account on an older, cheaper
		// hash), so the check holds one slot for as long as an unknown name does.
		const [real] = await Promise.allSettled([
			scryptRaw(password, salt, keylen, { ...o, maxmem: MAXMEM }),
			pad
				? scryptRaw(password, DUMMY_SALT, KEY_LENGTH, { N, r: R, p: P, maxmem: MAXMEM })
				: undefined
		]);
		if (real.status === 'rejected') throw real.reason;
		return real.value;
	} finally {
		// Hand the slot straight to the next waiter, else free it.
		const next = waiting.shift();
		if (next) next();
		else running--;
	}
}

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P });
	return `scrypt:${N}:${R}:${P}:${salt.toString('base64url')}:${key.toString('base64url')}`;
}

// Salt for the stand-in hash below; any fixed value does, the result is thrown away.
const DUMMY_SALT = Buffer.alloc(16);

async function dummyScrypt(password: string): Promise<void> {
	await scrypt(password, DUMMY_SALT, KEY_LENGTH, { N, r: R, p: P });
}

// A missing or malformed stored hash still costs one scrypt at the current parameters, so a
// failed login takes the same time whether or not the account exists or has a usable hash.
// An account still on an older, cheaper hash would verify in a fraction of that time (and
// show it exists), so the dummy runs alongside its check, see needsRehash.
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
	const parts = stored?.split(':') ?? [];
	// An empty key would verify anything (zero-length compare), so it counts as malformed.
	if (parts.length !== 6 || parts[0] !== 'scrypt' || !parts[5]) {
		await dummyScrypt(password);
		return false;
	}
	const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
	const salt = Buffer.from(saltB64, 'base64url');
	const expected = Buffer.from(hashB64, 'base64url');
	let key: Buffer;
	try {
		// The dummy runs alongside, in the same slot: the check takes as long as the dummy
		// alone and holds as many slots as an unknown username does (after, or in a
		// second slot, would show up against concurrent load).
		key = await scrypt(
			password,
			salt,
			expected.length,
			{ N: parseInt(nStr), r: parseInt(rStr), p: parseInt(pStr) },
			needsRehash(stored!)
		);
	} catch {
		// Garbled or oversized parameters (non-numeric, N*r above MAXMEM, empty key):
		// a failed login, not a 500.
		await dummyScrypt(password);
		return false;
	}
	return timingSafeEqual(key, expected);
}

/** True when the stored hash was made with weaker parameters than hashPassword uses now. */
export function needsRehash(stored: string): boolean {
	const parts = stored.split(':');
	if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
	const [n, r, p] = [parseInt(parts[1]), parseInt(parts[2]), parseInt(parts[3])];
	return n < N || r < R || p < P;
}
