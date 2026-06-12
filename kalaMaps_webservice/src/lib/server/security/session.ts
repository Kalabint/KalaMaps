import { createHash, randomBytes } from 'node:crypto';
import { appQuery } from '$lib/server/storage/appDb';
import type { SessionUser } from '$lib/types';

export const SESSION_COOKIE = 'km_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const sessionCookieOptions = {
	path: '/',
	httpOnly: true,
	secure: process.env.NODE_ENV === 'production',
	sameSite: 'lax' as const,
	maxAge: SESSION_TTL_MS / 1000
};

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export async function createSession(userId: number): Promise<string> {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
	await appQuery('INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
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
	expires_at: Date;
}

/**
 * Returns the session's user, or null when the token is unknown, expired,
 * or the account is disabled. Extends the session (sliding expiry) once it
 * has passed the halfway point of its lifetime.
 */
export async function validateSession(token: string): Promise<SessionUser | null> {
	const tokenHash = hashToken(token);
	const r = await appQuery<SessionRow>(
		`SELECT u.id, u.username, u.name, u.email, u.is_admin, u.oidc_sub, s.expires_at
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
		await appQuery('UPDATE km_sessions SET expires_at = $2 WHERE token_hash = $1', [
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
		oidcSub: row.oidc_sub
	};
}

export async function destroySession(token: string): Promise<void> {
	await appQuery('DELETE FROM km_sessions WHERE token_hash = $1', [hashToken(token)]);
}

/**
 * Data-plane credential for OIDC sessions (Traccar WS relay, map defaults).
 * Grants no identity. The raw-node WS relay (src/server.ts) reads the same
 * cookie name by literal — it builds outside the SvelteKit alias graph.
 */
export const TRACCAR_TOKEN_COOKIE = 'traccar_token';
export const traccarTokenCookieOptions = {
	path: '/',
	httpOnly: true,
	secure: process.env.NODE_ENV === 'production',
	sameSite: 'lax' as const,
	maxAge: 60 * 60 * 24 * 7
};
