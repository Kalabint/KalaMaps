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

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export async function createSession(userId: number): Promise<string> {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
	await kmQuery('INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
		hashToken(token),
		userId,
		expiresAt
	]);
	return token;
}

interface SessionRow {
	id: string;
	username: string;
	name: string;
	email: string;
	is_admin: boolean;
	oidc_sub: string | null;
	oidc_issuer: string | null;
	prefs: unknown;
	expires_at: Date;
}

/**
 * Returns the session's user, or null when the token is unknown, expired,
 * or the account is disabled. Extends the session (sliding expiry) once it
 * has passed the halfway point of its lifetime.
 */
export async function validateSession(token: string): Promise<SessionUser | null> {
	const tokenHash = hashToken(token);
	const r = await kmQuery<SessionRow>(
		`SELECT u.id, u.username, u.name, u.email, u.is_admin, u.oidc_sub, u.oidc_issuer, u.prefs, s.expires_at
		 FROM km_sessions s
		 JOIN km_users u ON u.id = s.user_id
		 WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled
		   AND (u.expires_at IS NULL OR u.expires_at > now())`,
		[tokenHash]
	);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];

	const remaining = new Date(row.expires_at).getTime() - Date.now();
	if (remaining < SESSION_TTL_MS / 2) {
		await kmQuery('UPDATE km_sessions SET expires_at = $2 WHERE token_hash = $1', [
			tokenHash,
			new Date(Date.now() + SESSION_TTL_MS)
		]);
	}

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
