import { appQuery } from '$lib/server/storage/appDb';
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

export interface KmDevice {
	id: number;
	name: string;
	disabled: boolean;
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
	const r = await appQuery<UserRow>(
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
	const r = await appQuery<{ n: number }>('SELECT count(*)::int AS n FROM km_users');
	return r.rows[0].n;
}

export async function getUserForLogin(username: string): Promise<{
	id: number;
	passwordHash: string | null;
	disabled: boolean;
	expired: boolean;
} | null> {
	// Service accounts are non-interactive — invisible to login
	const r = await appQuery<UserRow>('SELECT * FROM km_users WHERE username = $1 AND NOT service', [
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
	const r = await appQuery<{ id: string }>(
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
	await appQuery(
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
}

export async function deleteUser(id: number): Promise<void> {
	await appQuery('DELETE FROM km_users WHERE id = $1', [id]);
}

/**
 * Provisions (or refreshes) a local account from an OIDC login.
 * The first user ever created becomes admin so a fresh OIDC-only install
 * is not locked out of user management.
 */
export async function upsertOidcUser(profile: {
	issuer: string;
	sub: string;
	name: string;
	email: string;
}): Promise<{ id: number; disabled: boolean }> {
	const count = await appQuery<{ n: number }>('SELECT count(*)::int AS n FROM km_users');
	const firstUser = count.rows[0].n === 0;
	const r = await appQuery<UserRow>(
		`INSERT INTO km_users (username, name, email, is_admin, oidc_issuer, oidc_sub)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (oidc_issuer, oidc_sub)
		 DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email
		 RETURNING *`,
		[`traccar-${profile.sub}`, profile.name, profile.email, firstUser, profile.issuer, profile.sub]
	);
	const row = r.rows[0];
	return { id: parseInt(row.id), disabled: row.disabled };
}

export async function listDevices(): Promise<KmDevice[]> {
	const r = await appQuery<{ device_id: string; name: string; disabled: boolean }>(
		'SELECT device_id, name, disabled FROM km_devices_meta ORDER BY device_id'
	);
	return r.rows.map((row) => ({
		id: parseInt(row.device_id),
		name: row.name,
		disabled: row.disabled
	}));
}

export async function listUserDevices(userId: number): Promise<KmDevice[]> {
	const r = await appQuery<{ device_id: string; name: string; disabled: boolean }>(
		`SELECT m.device_id, m.name, m.disabled
		 FROM km_devices_meta m
		 JOIN km_device_access a ON a.device_id = m.device_id
		 WHERE a.user_id = $1
		 ORDER BY m.device_id`,
		[userId]
	);
	return r.rows.map((row) => ({
		id: parseInt(row.device_id),
		name: row.name,
		disabled: row.disabled
	}));
}

export async function getUserDeviceIds(userId: number): Promise<number[]> {
	const r = await appQuery<{ device_id: string }>(
		'SELECT device_id FROM km_device_access WHERE user_id = $1',
		[userId]
	);
	return r.rows.map((row) => parseInt(row.device_id));
}

export async function getAllDeviceIds(): Promise<number[]> {
	const r = await appQuery<{ device_id: string }>('SELECT device_id FROM km_devices_meta');
	return r.rows.map((row) => parseInt(row.device_id));
}

/** Replaces a user's device grants with the given set (admin UI). */
export async function setUserDevices(userId: number, deviceIds: number[]): Promise<void> {
	await appQuery('DELETE FROM km_device_access WHERE user_id = $1', [userId]);
	if (deviceIds.length > 0) {
		await appQuery(
			`INSERT INTO km_device_access (user_id, device_id)
			 SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`,
			[userId, deviceIds]
		);
	}
}

/** Upserts device metadata and grants the user access (OIDC login import). */
export async function importDevicesForUser(userId: number, devices: KmDevice[]): Promise<void> {
	if (devices.length === 0) return;
	await appQuery(
		`INSERT INTO km_devices_meta (device_id, name, disabled)
		 SELECT unnest($1::bigint[]), unnest($2::text[]), unnest($3::boolean[])
		 ON CONFLICT (device_id)
		 DO UPDATE SET name = EXCLUDED.name, disabled = EXCLUDED.disabled`,
		[devices.map((d) => d.id), devices.map((d) => d.name), devices.map((d) => d.disabled)]
	);
	await appQuery(
		`INSERT INTO km_device_access (user_id, device_id)
		 SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`,
		[userId, devices.map((d) => d.id)]
	);
}
