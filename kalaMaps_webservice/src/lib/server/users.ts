import { kmQuery } from '$lib/server/storage/kalamapsDb';
import type { SessionUser } from '$lib/types';

export interface KmUserRecord extends SessionUser {
	disabled: boolean;
	expiresAt: string | null;
	// prepared, not enforced yet — see km_users schema comment
	readonly: boolean;
	hasPassword: boolean;
	oidcIssuer: string | null;
	deviceIds: number[];
	createdAt: string;
}

interface UserRow {
	id: string;
	username: string;
	name: string;
	email: string;
	password_hash: string | null;
	is_admin: boolean;
	disabled: boolean;
	expires_at: Date | null;
	readonly: boolean;
	oidc_issuer: string | null;
	oidc_sub: string | null;
	created_at: Date;
	device_ids?: string[];
}

function rowToRecord(row: UserRow): KmUserRecord {
	return {
		id: parseInt(row.id),
		username: row.username,
		name: row.name,
		email: row.email,
		isAdmin: row.is_admin,
		disabled: row.disabled,
		expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
		readonly: row.readonly,
		hasPassword: row.password_hash !== null,
		oidcIssuer: row.oidc_issuer,
		oidcSub: row.oidc_sub,
		deviceIds: (row.device_ids ?? []).map((id) => parseInt(id)),
		createdAt: row.created_at.toISOString()
	};
}

export async function listUsers(): Promise<KmUserRecord[]> {
	const r = await kmQuery<UserRow>(
		`SELECT u.*, COALESCE(array_agg(a.device_id) FILTER (WHERE a.device_id IS NOT NULL), '{}') AS device_ids
		 FROM km_users u
		 LEFT JOIN km_device_access a ON a.user_id = u.id
		 WHERE NOT u.service
		 GROUP BY u.id
		 ORDER BY u.id`
	);
	return r.rows.map(rowToRecord);
}

export async function userCount(): Promise<number> {
	const r = await kmQuery<{ n: number }>('SELECT count(*)::int AS n FROM km_users');
	return r.rows[0].n;
}

export async function getUserForLogin(username: string): Promise<{
	id: number;
	passwordHash: string | null;
	disabled: boolean;
	expired: boolean;
} | null> {
	// Service accounts are non-interactive — invisible to login
	const r = await kmQuery<UserRow>('SELECT * FROM km_users WHERE username = $1 AND NOT service', [
		username
	]);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];
	return {
		id: parseInt(row.id),
		passwordHash: row.password_hash,
		disabled: row.disabled,
		expired: row.expires_at != null && row.expires_at.getTime() < Date.now()
	};
}

export async function createUser(fields: {
	username: string;
	name: string;
	email: string;
	passwordHash: string;
	isAdmin: boolean;
}): Promise<number> {
	const r = await kmQuery<{ id: string }>(
		`INSERT INTO km_users (username, name, email, password_hash, is_admin)
		 VALUES ($1, $2, $3, $4, $5) RETURNING id`,
		[fields.username, fields.name, fields.email, fields.passwordHash, fields.isAdmin]
	);
	return parseInt(r.rows[0].id);
}

export async function updateUser(
	id: number,
	fields: {
		name: string;
		email: string;
		isAdmin: boolean;
		disabled: boolean;
		expiresAt: Date | null;
		passwordHash?: string;
	}
): Promise<void> {
	await kmQuery(
		`UPDATE km_users SET name = $2, email = $3, is_admin = $4, disabled = $5, expires_at = $6,
		 password_hash = COALESCE($7, password_hash)
		 WHERE id = $1`,
		[
			id,
			fields.name,
			fields.email,
			fields.isAdmin,
			fields.disabled,
			fields.expiresAt,
			fields.passwordHash ?? null
		]
	);
	// A password change must not leave stolen sessions valid for their 7-day
	// sliding window — revoke all of the user's sessions on a password write.
	if (fields.passwordHash) {
		await kmQuery('DELETE FROM km_sessions WHERE user_id = $1', [id]);
	}
}

/** Focused flag update for the inline table toggle — leaves all other fields intact
 * (the full updateUser would blank anything not in a partial submission). */
export async function setUserDisabled(id: number, disabled: boolean): Promise<void> {
	await kmQuery('UPDATE km_users SET disabled = $2 WHERE id = $1', [id, disabled]);
}

export async function deleteUser(id: number): Promise<void> {
	await kmQuery('DELETE FROM km_users WHERE id = $1', [id]);
}

/**
 * Provisions (or refreshes) a local account from an OIDC login.
 * The first user ever created becomes admin so a fresh OIDC-only install
 * is not locked out of user management.
 */
export async function upsertOidcUser(
	profile: {
		issuer: string;
		sub: string;
		name: string;
		email: string;
	},
	autoEnable: boolean
): Promise<{ id: number; disabled: boolean; created: boolean }> {
	const count = await kmQuery<{ n: number }>('SELECT count(*)::int AS n FROM km_users');
	const firstUser = count.rows[0].n === 0;
	// Approval mode: new accounts arrive disabled unless auto-enable is on.
	// The conflict path never touches disabled - admin decisions stick.
	const r = await kmQuery<UserRow & { created: boolean }>(
		`INSERT INTO km_users (username, name, email, is_admin, disabled, oidc_issuer, oidc_sub)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)
		 ON CONFLICT (oidc_issuer, oidc_sub)
		 DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email
		 RETURNING *, (xmax = 0) AS created`,
		[
			`traccar-${profile.sub}`,
			profile.name,
			profile.email,
			firstUser,
			!(firstUser || autoEnable),
			profile.issuer,
			profile.sub
		]
	);
	const row = r.rows[0];
	return { id: parseInt(row.id), disabled: row.disabled, created: row.created };
}
