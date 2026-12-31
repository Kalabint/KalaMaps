import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { importDevicesForUser, type TraccarDevice } from './devices';
import { setUserPrefs } from './userPrefs';
import { prefsFromTraccarUser } from '$lib/userPrefs';
import type { SessionUser } from '$lib/types';
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
import { endSharesWithoutRight } from '$lib/server/security/shareToken';
import { publishShareChange } from '$lib/shared/shareBus';
import { publishListChange } from '$lib/shared/pushBus';
import { logger } from '$lib/logger';
import { audit } from '$lib/server/security/audit';

// The admin user list is identity + access only; UI prefs are the user's own
// business (read via the session, written from /settings/preferences).
export interface KmUserRecord extends Omit<SessionUser, 'prefs'> {
	disabled: boolean;
	expiresAt: string | null;
	// Traccar's User.readonly: the person may not change the own account (password)
	readonly: boolean;
	hasPassword: boolean;
	oidcIssuer: string | null;
	/** The granted devices (the allow set) as deviceRefKey tokens. */
	deviceKeys: string[];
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
	devices?: DeviceRef[];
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
		deviceKeys: (row.devices ?? []).map(deviceRefKey),
		createdAt: row.created_at.toISOString()
	};
}

export async function listUsers(): Promise<KmUserRecord[]> {
	const r = await kmQuery<UserRow>(
		`SELECT u.*, json_agg(json_build_object('serverId', a.server_id, 'deviceId', a.device_id)
		                     ORDER BY a.server_id, a.device_id)
		             FILTER (WHERE a.device_id IS NOT NULL) AS devices
		 FROM km_users u
		 LEFT JOIN km_device_access a ON a.user_id = u.id AND a.kind = 'allow'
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

/**
 * Whether any account could actually complete a password login — the same
 * conditions the login action rejects on. OIDC provisioning inserts users with
 * no password_hash, so an OIDC-only estate has nobody who can use the local
 * form; without this the form still renders and answers every attempt with
 * "invalid username or password", which reads as a typo rather than as an
 * absent login method.
 */
export async function localLoginAvailable(): Promise<boolean> {
	const r = await kmQuery<{ available: boolean }>(
		`SELECT EXISTS (
			SELECT 1 FROM km_users
			WHERE NOT service AND NOT disabled AND password_hash IS NOT NULL
			  AND (expires_at IS NULL OR expires_at > now())
		) AS available`
	);
	return r.rows[0]?.available === true;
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

/**
 * Swaps a password hash for a stronger one of the same password (login-time rehash).
 * Compare-and-set on the old hash, so a concurrent admin reset or own-password change
 * wins; no session is touched (updateUser would sign the user out everywhere).
 */
export async function upgradePasswordHash(
	id: number,
	oldHash: string,
	newHash: string
): Promise<void> {
	await kmQuery('UPDATE km_users SET password_hash = $3 WHERE id = $1 AND password_hash = $2', [
		id,
		oldHash,
		newHash
	]);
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

// Serialises "who is the first user": the first-run setup and the first OIDC login both take
// it while km_users is empty. A single INSERT ... WHERE NOT EXISTS is not enough, because
// under READ COMMITTED its snapshot predates the lock wait; the lock and the check are
// separate statements in one transaction, so the check sees the winner's committed row.
const FIRST_USER_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended('km_users:first', 0))";

/**
 * Creates the initial admin only if km_users is still empty. Returns the new id, or null
 * when another account already exists (the caller answers "setup already completed").
 */
export async function createFirstAdmin(
	username: string,
	passwordHash: string
): Promise<number | null> {
	return kmTransaction(async (c) => {
		await c.query(FIRST_USER_LOCK);
		const r = await c.query<{ id: string }>(
			`INSERT INTO km_users (username, name, email, password_hash, is_admin)
			 SELECT $1, $1, '', $2, true
			 WHERE NOT EXISTS (SELECT 1 FROM km_users)
			 RETURNING id`,
			[username, passwordHash]
		);
		return r.rowCount ? parseInt(r.rows[0].id) : null;
	});
}

export async function updateUser(
	id: number,
	fields: {
		name: string;
		email: string;
		isAdmin: boolean;
		disabled: boolean;
		expiresAt: Date | null;
		readonly: boolean;
		passwordHash?: string;
	}
): Promise<void> {
	// One transaction: the write and the session deletion become visible together, so no
	// request is validated between them, and a login's session insert (which waits on the
	// row lock) lands after the DELETE and sees the new state.
	await kmTransaction(async (c) => {
		// `prev` reads the row as it was before this UPDATE (one snapshot for the statement).
		const r = await c.query<{ was_blocked: boolean | null }>(
			`WITH prev AS (SELECT disabled, expires_at FROM km_users WHERE id = $1)
			 UPDATE km_users SET name = $2, email = $3, is_admin = $4, disabled = $5, expires_at = $6,
			 readonly = $8, password_hash = COALESCE($7, password_hash)
			 WHERE id = $1
			 RETURNING (SELECT disabled OR (expires_at IS NOT NULL AND expires_at <= now()) FROM prev)
			   AS was_blocked`,
			[
				id,
				fields.name,
				fields.email,
				fields.isAdmin,
				fields.disabled,
				fields.expiresAt,
				fields.passwordHash ?? null,
				fields.readonly
			]
		);
		// A password change, disabling the account or setting its expiry in the past must
		// not leave sessions (stolen ones included) alive to come back when the account is
		// enabled again: delete all of the user's sessions. findSession already refuses
		// them meanwhile; this ends them for good. Every disable path goes through here.
		// An account that was already disabled or past its expiry before this write (it
		// lapsed on its own, or was disabled elsewhere, and nothing deleted its sessions)
		// also loses them, so re-enabling or extending cannot bring an old cookie back.
		if (
			fields.passwordHash ||
			fields.disabled ||
			(fields.expiresAt && fields.expiresAt.getTime() <= Date.now()) ||
			r.rows[0]?.was_blocked
		) {
			await c.query('DELETE FROM km_sessions WHERE user_id = $1', [id]);
			// The same for access keys: one made by whoever had the account must not
			// outlive an administrator's reset.
			await c.query('DELETE FROM km_api_keys WHERE user_id = $1', [id]);
		}
		// Share links end with a disable and a password reset. An expiry only pauses
		// them (the lookup refuses them), so that a later date brings them back.
		if (fields.passwordHash || fields.disabled) {
			await c.query(
				'UPDATE km_share_tokens SET revoked_at = now() WHERE created_by = $1 AND revoked_at IS NULL',
				[id]
			);
		}
	});
	// Also ends those of an administrator who no longer is one.
	await endSharesWithoutRight(id);
	// An administrator sees every device.
	publishListChange();
}

export async function deleteUser(id: number, deletedBy: number): Promise<void> {
	// One statement: the account does not go without its marker.
	await kmQuery(
		`WITH gone AS (DELETE FROM km_users WHERE id = $1 RETURNING oidc_issuer, oidc_sub)
		 INSERT INTO km_deleted_users (oidc_issuer, oidc_sub, deleted_by)
		 SELECT oidc_issuer, oidc_sub, $2::bigint FROM gone
		  WHERE oidc_issuer IS NOT NULL AND oidc_sub IS NOT NULL
		 ON CONFLICT (oidc_issuer, oidc_sub)
		 DO UPDATE SET deleted_at = now(), deleted_by = EXCLUDED.deleted_by`,
		[id, deletedBy]
	);
	// The rows of their links went with the account.
	publishShareChange();
}

/** A person brought back by a Sync or a sign-in is not a deleted account any more. */
async function liftDeletedMark(issuer: string, sub: string): Promise<void> {
	await kmQuery('DELETE FROM km_deleted_users WHERE oidc_issuer = $1 AND oidc_sub = $2', [
		issuer,
		sub
	]);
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
): Promise<{ id: number; disabled: boolean; expired: boolean; created: boolean }> {
	// Approval mode: new accounts arrive disabled unless auto-enable is on.
	// The conflict path never touches disabled - admin decisions stick.
	const upsert = (
		q: (text: string, params: unknown[]) => Promise<{ rows: (UserRow & { created: boolean })[] }>,
		firstUser: boolean
	) =>
		q(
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
	let r: { rows: (UserRow & { created: boolean })[] };
	if ((await userCount()) === 0) {
		// Possibly the first user (-> admin): count and insert under the same lock as setup.
		r = await kmTransaction(async (c) => {
			await c.query(FIRST_USER_LOCK);
			const n = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM km_users');
			return upsert(
				(text, params) => c.query<UserRow & { created: boolean }>(text, params),
				n.rows[0].n === 0
			);
		});
	} else {
		r = await upsert(
			(text, params) => kmQuery<UserRow & { created: boolean }>(text, params),
			false
		);
	}
	const row = r.rows[0];
	if (row.created) await liftDeletedMark(profile.issuer, profile.sub);
	return {
		id: parseInt(row.id),
		disabled: row.disabled,
		// `<=` matches findSession's `expires_at > now()`
		expired: row.expires_at != null && row.expires_at.getTime() <= Date.now(),
		created: row.created
	};
}

export interface UserSyncResult {
	/** Roster entries processed (service account and temporary accounts excluded). */
	users: number;
	/** New km_users rows. */
	created: number;
	/** Rows skipped on a username collision (different issuer, same traccar-<id> username). */
	skippedUsername: number;
	/** Those usernames. */
	takenUsernames: string[];
	/** Allow grants written across all users (count of devices returned per user). */
	grants: number;
	/** Users whose devices could not be fetched or granted (non-fatal). */
	grantErrors: number;
}

/** Postgres unique-violation on km_users.username: a row from a DIFFERENT issuer
 * already owns this traccar-<id> username (the (issuer, sub) key did not match). */
function isUsernameCollision(err: unknown): boolean {
	const e = err as { code?: string; constraint?: string; message?: string };
	return (
		e?.code === '23505' &&
		((e.constraint ?? '').includes('km_users_username_key') ||
			(e.message ?? '').includes('km_users_username_key'))
	);
}

/**
 * Bulk-provisions OIDC accounts and their device grants from a connection's
 * Traccar roster (the admin's Sync, and the device poller with `addOnly`), so
 * accounts exist before the first login. Same account shape as upsertOidcUser, and
 * the same invariant: the conflict path refreshes name/email ONLY; disabled and
 * is_admin are admin decisions and stick. is_admin is always false here (KalaMaps
 * admin is never mirrored from Traccar), and there is no first-user-becomes-admin:
 * neither caller runs before an account exists.
 *
 * `addOnly` (the automatic round) gives devices and settings to the accounts it
 * creates and to no other, so that it undoes nothing set here; it adds no account
 * deleted here and no person a local account names as its Traccar login. It adds a
 * person only once Traccar has told their devices, as no later round gives them,
 * and throws when Traccar does not say whose token it holds.
 */
export async function syncServerUsers(
	serverId: string,
	apiUrl: string,
	serviceToken: string,
	issuer: string,
	autoEnable: boolean,
	{ addOnly = false }: { addOnly?: boolean } = {}
): Promise<UserSyncResult> {
	const base = apiUrl.replace(/\/$/, '');
	const headers = { Authorization: `Bearer ${serviceToken}`, Accept: 'application/json' };

	// The service token's OWN Traccar account must not be provisioned as a
	// person. The Sync goes on without the exclusion where /session does not name
	// it; the automatic round, which runs unattended, does not.
	let serviceAccountId: number | null = null;
	try {
		const session = await fetch(`${base}/session`, { headers });
		if (session.ok) {
			const me = (await session.json()) as { id?: number };
			if (typeof me?.id === 'number') serviceAccountId = me.id;
		}
	} catch {
		// unreachable /session
	}
	if (addOnly && serviceAccountId === null) {
		throw new Error('Traccar did not say whose token this is.');
	}

	const resp = await fetch(`${base}/users`, { headers });
	if (!resp.ok) {
		if (resp.status === 400 || resp.status === 403) {
			throw new Error(
				"The service token's account cannot list users. It must be an admin (or a manager) in Traccar."
			);
		}
		throw new Error(`Traccar /users failed: ${resp.status} ${resp.statusText}`);
	}
	const body = (await resp.json()) as {
		id?: number;
		name?: string;
		email?: string;
		latitude?: number;
		longitude?: number;
		zoom?: number;
		attributes?: Record<string, unknown>;
		disabled?: boolean;
		expirationTime?: string | null;
		// Traccar's stand-in account behind a shared device link, not a person
		temporary?: boolean;
	}[];
	const roster = (Array.isArray(body) ? body : []).filter(
		(u) => u && typeof u.id === 'number' && u.id !== serviceAccountId && !u.temporary
	);

	const result: UserSyncResult = {
		users: roster.length,
		created: 0,
		skippedUsername: 0,
		takenUsernames: [],
		grants: 0,
		grantErrors: 0
	};

	// The accounts this issuer has, the ones deleted here, and the people who are
	// here as local accounts.
	const known = new Set<string>();
	const deleted = new Set<string>();
	const local = new Set<string>();
	if (addOnly) {
		const r = await kmQuery<{ oidc_sub: string | null; email: string; deleted: boolean }>(
			`SELECT oidc_sub, email, false AS deleted FROM km_users
			  WHERE NOT service AND (oidc_issuer = $1 OR oidc_sub IS NULL)
			 UNION ALL
			 SELECT oidc_sub, '', true FROM km_deleted_users WHERE oidc_issuer = $1`,
			[issuer]
		);
		for (const row of r.rows) {
			if (row.oidc_sub === null) {
				if (row.email) local.add(row.email.toLowerCase());
			} else (row.deleted ? deleted : known).add(row.oidc_sub);
		}
	}

	const devicesOf = async (traccarId: number): Promise<TraccarDevice[]> => {
		const resp = await fetch(`${base}/devices?userId=${traccarId}`, { headers });
		if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText}`);
		const body = (await resp.json()) as TraccarDevice[];
		return (Array.isArray(body) ? body : []).filter((d) => d && typeof d.id === 'number');
	};

	for (const u of roster) {
		const traccarId = u.id as number;
		const sub = String(traccarId);
		let devices: TraccarDevice[] | undefined;
		if (addOnly) {
			if (deleted.has(sub)) continue;
			if (!known.has(sub)) {
				if (u.email && local.has(u.email.toLowerCase())) continue;
				try {
					devices = await devicesOf(traccarId);
				} catch {
					result.grantErrors++;
					continue; // the next round asks again
				}
			}
		}
		const blocked =
			u.disabled === true || (!!u.expirationTime && Date.parse(u.expirationTime) <= Date.now());
		let kmUserId: number;
		let created: boolean;
		let disabled: boolean;
		try {
			// The marker is part of the insert, so that a round under way during a
			// delete does not bring the account back.
			const r = await kmQuery<{ id: string; created: boolean; disabled: boolean }>(
				`INSERT INTO km_users (username, name, email, is_admin, disabled, oidc_issuer, oidc_sub)
				 SELECT $1::text, $2::text, $3::text, $4::boolean, $5::boolean, $6::text, $7::text
				  WHERE NOT $8::boolean OR NOT EXISTS (
				        SELECT 1 FROM km_deleted_users WHERE oidc_issuer = $6::text AND oidc_sub = $7::text)
				 ON CONFLICT (oidc_issuer, oidc_sub)
				 DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email
				 RETURNING id, (xmax = 0) AS created, disabled`,
				[
					`traccar-${traccarId}`,
					u.name || u.email || `traccar-${traccarId}`,
					u.email ?? '',
					false,
					blocked || !autoEnable,
					issuer,
					sub,
					addOnly
				]
			);
			if (!r.rows[0]) continue; // deleted here
			kmUserId = parseInt(r.rows[0].id);
			({ created, disabled } = r.rows[0]);
		} catch (err) {
			if (isUsernameCollision(err)) {
				result.skippedUsername++;
				result.takenUsernames.push(`traccar-${traccarId}`);
				continue;
			}
			throw err;
		}

		if (created) {
			result.created++;
			if (!addOnly) await liftDeletedMark(issuer, sub);
			await audit(
				{ id: kmUserId, username: `traccar-${sub}` },
				'oidc-provision',
				`user:${kmUserId}`,
				{ pending: disabled, by: 'sync' }
			);
		} else if (addOnly) {
			continue;
		}

		// One person's failed write leaves the others their turn.
		try {
			devices ??= await devicesOf(traccarId);
			await importDevicesForUser(serverId, kmUserId, devices);
			result.grants += devices.length;
		} catch {
			result.grantErrors++;
		}
		try {
			// Same prefs the OIDC login copies; the roster already carries them.
			await setUserPrefs(kmUserId, prefsFromTraccarUser(u));
		} catch (err) {
			logger.warn('user sync: settings not written', {
				userId: kmUserId,
				message: err instanceof Error ? err.message : String(err)
			});
		}
	}

	return result;
}
