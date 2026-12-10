/**
 * In-memory limiter shared by the login, account-creation, own-password and share-link
 * paths. Single process (src/server.ts), so a Map is enough; state is lost on restart,
 * which only forgives. Keys come from requestIdentity (IPv6 already cut to its /64) or
 * the typed username, so the maps are capped and pruned. Back-off state (fail:, user:)
 * and the cheap rate: counters live in separate maps: an unauthenticated flood of
 * rate: keys must not push a blocked address or username out.
 */

import { createHash } from 'node:crypto';

const MAX_KEYS = 20_000;
const PRUNE_EVERY_MS = 60_000;

/** Per-address cap on failed password checks (login and own-password change together). */
export const IP_FAIL_MAX = 20;
export const IP_FAIL_WINDOW_MS = 15 * 60_000;
/** Failures per username before back-off starts, first delay, and the ceiling. */
export const USER_FREE_FAILS = 5;
export const USER_BACKOFF_BASE_MS = 15_000;
export const USER_BACKOFF_MAX_MS = 15 * 60_000;
/** A username's failure count is forgotten after this long without a failure. */
export const USER_IDLE_MS = 60 * 60_000;

interface Entry {
	count: number;
	start: number;
	blockedUntil: number;
	last: number;
	expires: number;
}

const failures = new Map<string, Entry>(); // fail:, user: (back-off state)
const counters = new Map<string, Entry>(); // rate: (fixed-window counters)
const mapOf = (key: string) => (key.startsWith('rate:') ? counters : failures);

function entry(key: string, now: number): Entry | undefined {
	const entries = mapOf(key);
	const e = entries.get(key);
	if (e && e.expires <= now) {
		entries.delete(key);
		return undefined;
	}
	return e;
}

/** Failures a key may hold before it starts to block (rate: counters never block). */
const threshold = (k: string) =>
	k.startsWith('user:') ? USER_FREE_FAILS : k.startsWith('fail:') ? IP_FAIL_MAX : Infinity;

/** The key stored last in each map. */
const previous = new Map<Map<string, Entry>, string>();

function store(key: string, e: Entry, now = Date.now()): void {
	const entries = mapOf(key);
	entries.delete(key); // re-insert: Map order = recency, so eviction drops the stalest
	entries.set(key, e);
	const before = previous.get(entries);
	previous.set(entries, key);
	if (entries.size <= MAX_KEYS) return;
	// Never the keys just stored (at saturation a new subject or address would then never
	// be counted). Prefer the stalest entry that blocks nobody and has not yet earned a
	// back-off (a fresh count-1 entry, cheap to lose); failing that, the one whose block
	// ends soonest.
	// This key and the one stored just before it (this attempt's address and subject) stay.
	const keep = new Set([key, before]);
	let victim: string | undefined;
	let soonest: string | undefined;
	for (const [k, v] of entries) {
		if (keep.has(k)) continue;
		if (v.blockedUntil <= now && v.count < threshold(k)) {
			victim = k;
			break;
		}
		if (soonest === undefined || v.blockedUntil < entries.get(soonest)!.blockedUntil) soonest = k;
	}
	entries.delete((victim ?? soonest)!);
}

function waitS(e: Entry | undefined, now: number): number {
	return e && e.blockedUntil > now ? Math.ceil((e.blockedUntil - now) / 1000) : 0;
}

// The subject is keyed exactly as the DB compares usernames (accounts are case-sensitive),
// through a fixed-size digest so a long name cannot share a prefix key with another.
const userKey = (subject: string) =>
	`user:${createHash('sha256').update(subject).digest('base64url')}`;
const failKey = (ip: string) => `fail:${ip}`;

/** Seconds to wait before this client/subject may try a password again; 0 = go ahead. */
export function passwordRetryAfter(ip: string, subject?: string, now = Date.now()): number {
	const byIp = waitS(entry(failKey(ip), now), now);
	const byUser = subject === undefined ? 0 : waitS(entry(userKey(subject), now), now);
	return Math.max(byIp, byUser);
}

/**
 * Counts one failed password check. The subject is counted whether or not the account
 * exists, so a 429 does not tell the two apart. The subject gets rising back-off and
 * never a hard lock; the address gets a cap per window.
 */
export function recordPasswordFailure(ip: string, subject?: string, now = Date.now()): void {
	let e = entry(failKey(ip), now);
	if (!e)
		e = { count: 0, start: now, blockedUntil: 0, last: now, expires: now + IP_FAIL_WINDOW_MS };
	e.count++;
	if (e.count >= IP_FAIL_MAX) e.blockedUntil = e.expires;
	store(failKey(ip), e, now);

	if (subject === undefined) return;
	let u = entry(userKey(subject), now);
	if (!u) u = { count: 0, start: now, blockedUntil: 0, last: now, expires: now };
	u.count++;
	u.last = now;
	if (u.count >= USER_FREE_FAILS) {
		const delay = Math.min(
			USER_BACKOFF_MAX_MS,
			USER_BACKOFF_BASE_MS * 2 ** (u.count - USER_FREE_FAILS)
		);
		u.blockedUntil = now + delay;
	}
	u.expires = Math.max(u.blockedUntil, now + USER_IDLE_MS);
	store(userKey(subject), u, now);
}

/**
 * Check and count in one synchronous step, before any await: the wait in seconds, or 0
 * after counting this attempt as a failure. Counting up front means a parallel burst sees
 * its own earlier members, so the caps hold however many requests are in flight and a
 * blocked request never reaches the scrypt queue. A blocked attempt is not counted. A
 * correct password takes the count back with passwordAttemptOk.
 */
export function beginPasswordAttempt(ip: string, subject?: string, now = Date.now()): number {
	const wait = passwordRetryAfter(ip, subject, now);
	if (wait === 0) recordPasswordFailure(ip, subject, now);
	return wait;
}

/** Takes back beginPasswordAttempt's count on the address, lifting its block below the cap. */
function takeBackAddressCount(ip: string, now: number): void {
	const e = entry(failKey(ip), now);
	if (!e) return;
	e.count = Math.max(0, e.count - 1);
	if (e.count < IP_FAIL_MAX) e.blockedUntil = 0;
	if (e.count === 0) failures.delete(failKey(ip));
}

/**
 * The password was right: takes back beginPasswordAttempt's count on the address and
 * clears the username's (or link's) back-off. Other failures from the address stay.
 */
export function passwordAttemptOk(ip: string, subject?: string, now = Date.now()): void {
	takeBackAddressCount(ip, now);
	if (subject !== undefined) failures.delete(userKey(subject));
}

/**
 * The attempt never reached a verdict (a database error, say): takes back
 * beginPasswordAttempt's one count on the address and on the subject, and keeps the
 * earlier failures of both. The subject's block is lifted only once its count is back
 * below the free allowance.
 */
export function cancelPasswordAttempt(ip: string, subject?: string, now = Date.now()): void {
	takeBackAddressCount(ip, now);
	if (subject === undefined) return;
	const u = entry(userKey(subject), now);
	if (!u) return;
	u.count = Math.max(0, u.count - 1);
	if (u.count === 0) failures.delete(userKey(subject));
	else if (u.count < USER_FREE_FAILS) u.blockedUntil = 0;
}

/**
 * Fixed-window counter: counts this call, and returns 0, or the seconds until the window
 * ends once `max` calls have been made in it (the refused call is not counted).
 */
export function rateLimit(
	scope: string,
	ip: string,
	max: number,
	windowMs: number,
	now = Date.now()
): number {
	const key = `rate:${scope}:${ip}`;
	let e = entry(key, now);
	if (!e) e = { count: 0, start: now, blockedUntil: 0, last: now, expires: now + windowMs };
	if (e.count >= max) return Math.ceil((e.expires - now) / 1000);
	e.count++;
	store(key, e, now);
	return 0;
}

export function _resetForTests(): void {
	failures.clear();
	counters.clear();
}

setInterval(() => {
	const now = Date.now();
	for (const m of [failures, counters]) for (const [k, e] of m) if (e.expires <= now) m.delete(k);
}, PRUNE_EVERY_MS).unref();
