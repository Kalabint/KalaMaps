import { createHash, randomBytes } from 'node:crypto';
import type { Cookies } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { clearBrowserPrefs } from '$lib/server/sharedPrefs';
import type { SessionUser } from '$lib/types';
import { normalizeUserPrefs } from '$lib/userPrefs';
import { sessionCandidates, sessionCookieName } from '$lib/shared/cookies';
import { isHttps, requestHost } from './requestIdentity';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type CookieEvent = Parameters<typeof isHttps>[0];
type SessionEvent = CookieEvent & { cookies: Cookies };

/**
 * Attributes for every cookie the app sets or clears (session, oidc_state,
 * oidc_redirect). `Secure` follows the request's scheme as the trusted proxy reports
 * it (isHttps): direct requests are plain http, where a Secure cookie would be
 * dropped, and NODE_ENV says nothing about which path a request took.
 */
export function cookieOptions(event: CookieEvent, extra: { maxAge?: number } = {}) {
	return {
		path: '/',
		httpOnly: true,
		secure: isHttps(event),
		sameSite: 'lax' as const,
		...extra
	};
}

export function sessionCookieOptions(event: CookieEvent) {
	return cookieOptions(event, { maxAge: SESSION_TTL_MS / 1000 });
}

/** The name of this address's session cookie, the only one the app sets or clears unasked. */
export function ownSessionCookie(event: CookieEvent): string {
	return sessionCookieName(requestHost(event));
}

/** The request's cookies that may hold a session, this address's first. */
export function sessionCookies(event: SessionEvent): { name: string; value: string }[] {
	return sessionCandidates(event.cookies.getAll(), requestHost(event));
}

/** Sets the cookie of a fresh login and ends the session it takes the place of. */
export async function setSessionCookie(event: SessionEvent, token: string): Promise<void> {
	const name = ownSessionCookie(event);
	const replaced = event.cookies.get(name);
	event.cookies.set(name, token, sessionCookieOptions(event));
	clearBrowserPrefs(event);
	if (!replaced) return;
	try {
		await destroySession(replaced);
	} catch (err) {
		logger.warn('Login: replaced session not ended', {
			message: err instanceof Error ? err.message : String(err)
		});
	}
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/**
 * Starts a session, or returns null when the account no longer is what the caller
 * verified: the INSERT only happens for an account that is enabled, unexpired and, when
 * `verifiedHash` is given, still holds the password hash the login checked. The user row
 * is locked FOR SHARE meanwhile, which conflicts with any UPDATE of it: a password
 * change, reset or disable that races a login in flight either commits first (this
 * re-check then fails) or waits until this row is committed (the DELETE that follows it
 * then removes it). Without that, a login that read the old hash before the change
 * would insert a session after the change had already ended all of them.
 */
export async function createSession(
	userId: number,
	verifiedHash: string | null = null
): Promise<string | null> {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
	const r = await kmQuery(
		`INSERT INTO km_sessions (token_hash, user_id, expires_at)
		 SELECT $1, id, $3 FROM km_users
		  WHERE id = $2 AND NOT disabled AND (expires_at IS NULL OR expires_at > now())
		    AND ($4::text IS NULL OR password_hash = $4)
		    FOR SHARE`,
		[hashToken(token), userId, expiresAt, verifiedHash]
	);
	return r.rowCount ? token : null;
}

export interface SessionRow {
	id: string;
	username: string;
	name: string;
	email: string;
	is_admin: boolean;
	oidc_sub: string | null;
	oidc_issuer: string | null;
	prefs: unknown;
}

/**
 * The first of the tokens that holds a session here, with its user; null when each is
 * unknown, expired, or its account disabled. The lifetime is fixed: expires_at is
 * created_at + 7 days, the same as the cookie's Max-Age, and use does not extend it.
 * The created_at bound also ends rows that an earlier sliding version had pushed past
 * that (the same predicate is in shared/relayDb.ts sessionUser).
 */
export async function findSession(
	tokens: string[]
): Promise<{ user: SessionUser; token: string } | null> {
	if (!tokens.length) return null;
	const hashes = tokens.map(hashToken);
	const r = await kmQuery<SessionRow & { token_hash: string }>(
		`SELECT s.token_hash, u.id, u.username, u.name, u.email, u.is_admin, u.oidc_sub,
		        u.oidc_issuer, u.prefs
		 FROM km_sessions s
		 JOIN km_users u ON u.id = s.user_id
		 WHERE s.token_hash = ANY($1::text[]) AND s.expires_at > now()
		   AND s.created_at > now() - interval '7 days'
		   AND NOT u.disabled AND (u.expires_at IS NULL OR u.expires_at > now())
		 ORDER BY array_position($1::text[], s.token_hash)
		 LIMIT 1`,
		[hashes]
	);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];
	return { user: toSessionUser(row), token: tokens[hashes.indexOf(row.token_hash)] };
}

export function toSessionUser(row: SessionRow): SessionUser {
	return {
		id: parseInt(row.id),
		username: row.username,
		name: row.name,
		email: row.email,
		isAdmin: row.is_admin,
		oidcSub: row.oidc_sub,
		oidcIssuer: row.oidc_issuer,
		prefs: normalizeUserPrefs(row.prefs)
	};
}

/** Ends every session of the user except the one holding `keepToken`. */
export async function endOtherSessions(userId: number, keepToken: string): Promise<number> {
	const r = await kmQuery('DELETE FROM km_sessions WHERE user_id = $1 AND token_hash <> $2', [
		userId,
		hashToken(keepToken)
	]);
	return r.rowCount ?? 0;
}

/**
 * Ends every session among the tokens that this database holds: what it does not know
 * (another KalaMaps's cookie) stays. Says which were ended and whose.
 */
export async function endSessions(
	tokens: string[]
): Promise<{ token: string; userId: number; username: string }[]> {
	if (!tokens.length) return [];
	const hashes = tokens.map(hashToken);
	const r = await kmQuery<{ token_hash: string; id: string; username: string }>(
		`DELETE FROM km_sessions s USING km_users u
		  WHERE u.id = s.user_id AND s.token_hash = ANY($1::text[])
		 RETURNING s.token_hash, u.id, u.username`,
		[hashes]
	);
	return r.rows.map((row) => ({
		token: tokens[hashes.indexOf(row.token_hash)],
		userId: parseInt(row.id),
		username: row.username
	}));
}

export async function destroySession(token: string): Promise<void> {
	await kmQuery('DELETE FROM km_sessions WHERE token_hash = $1', [hashToken(token)]);
}
