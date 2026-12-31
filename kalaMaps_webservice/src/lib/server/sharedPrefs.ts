/**
 * The preferences of an account many people use at once (KM_SHARED_ACCOUNT, the public
 * demo's visitor): what one of them sets lives in a cookie of their own browser and is
 * laid over the account's, which stays as it is.
 */
import { env } from '$env/dynamic/private';
import { error, type Cookies } from '@sveltejs/kit';
import { SESSION_COOKIE, sessionCookieName } from '$lib/shared/cookies';
import type { SessionUser } from '$lib/types';
import { normalizeUserPrefs, USER_PREFS_GUARDS, USER_PREFS_KEYS } from '$lib/userPrefs';
import type { UserPrefs } from '$lib/userPrefs';
import { requestHost } from './security/requestIdentity';
import { cookieOptions, sessionCookieOptions } from './security/session';

/** A browser keeps about 4 kB of one cookie. */
const MAX_COOKIE_CHARS = 3500;

type PrefsEvent = Parameters<typeof requestHost>[0] &
	Parameters<typeof cookieOptions>[0] & { cookies: Cookies };

/** Per port, as the session cookie is: cookies are kept by host name alone. */
function cookieName(event: PrefsEvent): string {
	return sessionCookieName(requestHost(event)).replace(SESSION_COOKIE, 'km_prefs');
}

export function isSharedAccount(user: SessionUser): boolean {
	return !!env.KM_SHARED_ACCOUNT && user.username === env.KM_SHARED_ACCOUNT;
}

/** The cookie's entries. It comes from outside: what fails its guard is dropped. */
function browserPrefs(event: PrefsEvent): Partial<UserPrefs> {
	const out: Partial<UserPrefs> = {};
	const value = event.cookies.get(cookieName(event));
	if (!value) return out;
	let raw: unknown;
	try {
		raw = JSON.parse(Buffer.from(value, 'base64url').toString());
	} catch {
		return out;
	}
	const o = (raw ?? {}) as Record<string, unknown>;
	for (const k of USER_PREFS_KEYS) {
		if (USER_PREFS_GUARDS[k](o[k])) Object.assign(out, { [k]: o[k] });
	}
	return out;
}

/** The session's user as this browser sees them. */
export function withBrowserPrefs(event: PrefsEvent, user: SessionUser): SessionUser {
	if (!isSharedAccount(user)) return user;
	return { ...user, prefs: { ...user.prefs, ...browserPrefs(event) } };
}

/** setUserPrefs for the shared account: `user` as withBrowserPrefs gave it. */
export function setBrowserPrefs(
	event: PrefsEvent,
	user: SessionUser,
	patch: Partial<UserPrefs>
): UserPrefs {
	const kept = { ...browserPrefs(event), ...patch };
	const value = Buffer.from(JSON.stringify(kept)).toString('base64url');
	if (value.length > MAX_COOKIE_CHARS) throw error(413, 'This is more than the browser can keep.');
	event.cookies.set(cookieName(event), value, sessionCookieOptions(event));
	return normalizeUserPrefs({ ...user.prefs, ...patch });
}

/** At sign-in and sign-out: the next person at this browser starts fresh. */
export function clearBrowserPrefs(event: PrefsEvent): void {
	const name = cookieName(event);
	if (event.cookies.get(name) !== undefined) event.cookies.delete(name, cookieOptions(event));
}
