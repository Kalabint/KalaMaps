/**
 * In-memory limiter shared by the login, account-creation, own-password and share-link
 * paths. Single process (src/server.ts), so a Map is enough; state is lost on restart,
 * which only forgives. Keys come from requestIdentity (IPv6 already cut to its /64) or
 * the typed username, so the map is capped (oldest entry evicted) and pruned.
 */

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

const entries = new Map<string, Entry>();

function entry(key: string, now: number): Entry | undefined {
	const e = entries.get(key);
	if (e && e.expires <= now) {
		entries.delete(key);
		return undefined;
	}
	return e;
}

function store(key: string, e: Entry): void {
	entries.delete(key); // re-insert: Map order = recency, so eviction drops the stalest
	entries.set(key, e);
	if (entries.size > MAX_KEYS) entries.delete(entries.keys().next().value as string);
}

function waitS(e: Entry | undefined, now: number): number {
	return e && e.blockedUntil > now ? Math.ceil((e.blockedUntil - now) / 1000) : 0;
}

const userKey = (username: string) => `user:${username.trim().toLowerCase().slice(0, 100)}`;
const failKey = (ip: string) => `fail:${ip}`;

/** Seconds to wait before this client/username may try a password again; 0 = go ahead. */
export function passwordRetryAfter(ip: string, username?: string, now = Date.now()): number {
	const byIp = waitS(entry(failKey(ip), now), now);
	const byUser = username === undefined ? 0 : waitS(entry(userKey(username), now), now);
	return Math.max(byIp, byUser);
}

/**
 * Counts one failed password check. The username is counted whether or not the account
 * exists, so a 429 does not tell the two apart. The username gets rising back-off and
 * never a hard lock; the address gets a cap per window.
 */
export function recordPasswordFailure(ip: string, username?: string, now = Date.now()): void {
	let e = entry(failKey(ip), now);
	if (!e)
		e = { count: 0, start: now, blockedUntil: 0, last: now, expires: now + IP_FAIL_WINDOW_MS };
	e.count++;
	if (e.count >= IP_FAIL_MAX) e.blockedUntil = e.expires;
	store(failKey(ip), e);

	if (username === undefined) return;
	let u = entry(userKey(username), now);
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
	store(userKey(username), u);
}

/**
 * Check and count in one synchronous step, before any await: the wait in seconds, or 0
 * after counting this attempt as a failure. Counting up front means a parallel burst sees
 * its own earlier members, so the caps hold however many requests are in flight and a
 * blocked request never reaches the scrypt queue. A blocked attempt is not counted. A
 * correct password takes the count back with passwordAttemptOk.
 */
export function beginPasswordAttempt(ip: string, username?: string, now = Date.now()): number {
	const wait = passwordRetryAfter(ip, username, now);
	if (wait === 0) recordPasswordFailure(ip, username, now);
	return wait;
}

/**
 * The password was right: takes back beginPasswordAttempt's count on the address and
 * clears the username's (or link's) back-off. Other failures from the address stay.
 */
export function passwordAttemptOk(ip: string, username?: string, now = Date.now()): void {
	const e = entry(failKey(ip), now);
	if (e) {
		e.count = Math.max(0, e.count - 1);
		if (e.count < IP_FAIL_MAX) e.blockedUntil = 0;
		if (e.count === 0) entries.delete(failKey(ip));
	}
	if (username !== undefined) entries.delete(userKey(username));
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
	store(key, e);
	return 0;
}

export function _resetForTests(): void {
	entries.clear();
}

setInterval(() => {
	const now = Date.now();
	for (const [k, e] of entries) if (e.expires <= now) entries.delete(k);
}, PRUNE_EVERY_MS).unref();
