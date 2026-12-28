import { createHash, randomBytes } from 'node:crypto';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import type { SessionUser } from '$lib/types';
import { normalizeUserPrefs } from '$lib/userPrefs';
import { isHttps } from './requestIdentity';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type CookieEvent = Parameters<typeof isHttps>[0];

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
 * Returns the session's user, or null when the token is unknown, expired,
 * or the account is disabled. The lifetime is fixed: expires_at is created_at + 7
 * days, the same as the cookie's Max-Age, and use does not extend it. The
 * created_at bound also ends rows that an earlier sliding version had pushed past
 * that (the same predicate is in shared/relayDb.ts sessionUser).
 */
export async function validateSession(token: string): Promise<SessionUser | null> {
	const r = await kmQuery<SessionRow>(
		`SELECT u.id, u.username, u.name, u.email, u.is_admin, u.oidc_sub, u.oidc_issuer, u.prefs
		 FROM km_sessions s
		 JOIN km_users u ON u.id = s.user_id
		 WHERE s.token_hash = $1 AND s.expires_at > now() AND s.created_at > now() - interval '7 days'
		   AND NOT u.disabled AND (u.expires_at IS NULL OR u.expires_at > now())`,
		[hashToken(token)]
	);
	if (r.rowCount === 0) return null;
	return toSessionUser(r.rows[0]);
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

export async function destroySession(token: string): Promise<void> {
	await kmQuery('DELETE FROM km_sessions WHERE token_hash = $1', [hashToken(token)]);
}

export { SESSION_COOKIE } from '$lib/shared/cookies';
