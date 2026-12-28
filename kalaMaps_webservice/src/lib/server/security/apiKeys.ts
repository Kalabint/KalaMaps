/**
 * Access keys: a program's way in, in place of the session cookie. A key is 256
 * random bits, so its sha256 is stored and no slow hash is needed. It acts as its
 * owner, and the owner's account is read on every request: a disabled or expired
 * account stops its keys, and device grants apply as they stand.
 *
 * What a key may call is decided elsewhere (api/catalog.ts).
 */
import { randomBytes } from 'node:crypto';
import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { hashToken, toSessionUser, type SessionRow } from './session';
import { logger } from '$lib/logger';
import type { SessionUser } from '$lib/types';

export const KEY_PREFIX = 'kmk_';
/** The prefix and 32 random bytes in base64url. */
const KEY_SHAPE = /^kmk_[\w-]{43}$/;
export const MAX_KEYS_PER_USER = 20;
export const MAX_KEY_NAME = 60;
/** Lifetimes a new key can be given, in days; null = no end. */
export const KEY_LIFETIMES = { '30d': 30, '90d': 90, '1y': 365, never: null } as const;
export type KeyLifetime = keyof typeof KEY_LIFETIMES;

/**
 * The access key of a request, as sent: null when the Authorization header carries
 * none. Anything that starts like a key counts, so that a damaged one is refused
 * rather than passed over for the cookie.
 */
export function bearerKey(request: Request): string | null {
	const m = /^bearer\s+(.*)$/i.exec(request.headers.get('authorization') ?? '');
	const token = m?.[1].trim();
	return token?.startsWith(KEY_PREFIX) ? token : null;
}

type KeyRow = SessionRow & { key_id: string; last_used_at: Date | null };

/** The key's owner, or null when the key is unknown or expired or the account may not log in. */
export async function validateKey(
	key: string
): Promise<{ keyId: number; user: SessionUser } | null> {
	if (!KEY_SHAPE.test(key)) return null;
	const r = await kmQuery<KeyRow>(
		`SELECT k.id AS key_id, k.last_used_at, u.id, u.username, u.name, u.email, u.is_admin,
		        u.oidc_sub, u.oidc_issuer, u.prefs
		 FROM km_api_keys k
		 JOIN km_users u ON u.id = k.user_id
		 WHERE k.token_hash = $1 AND (k.expires_at IS NULL OR k.expires_at > now())
		   AND NOT u.service AND NOT u.disabled AND (u.expires_at IS NULL OR u.expires_at > now())`,
		[hashToken(key)]
	);
	const row = r.rows[0];
	if (!row) return null;
	const keyId = parseInt(row.key_id);
	await touch(keyId, row.last_used_at);
	return { keyId, user: toSessionUser(row) };
}

const TOUCH_EVERY_MS = 60_000;

/** Records the use, at most once a minute per key; a failure does not refuse the request. */
async function touch(keyId: number, last: Date | null): Promise<void> {
	if (last && Date.now() - new Date(last).getTime() < TOUCH_EVERY_MS) return;
	try {
		// The condition again in SQL: parallel requests write once.
		await kmQuery(
			`UPDATE km_api_keys SET last_used_at = now()
			 WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
			[keyId]
		);
	} catch (err) {
		logger.warn('Access key: last use not recorded', {
			keyId,
			message: err instanceof Error ? err.message : String(err)
		});
	}
}

export interface ApiKeyInfo {
	id: number;
	name: string;
	/** The key's last 4 characters. */
	hint: string;
	createdAt: string;
	expiresAt: string | null;
	lastUsedAt: string | null;
}

interface InfoRow {
	id: string;
	name: string;
	hint: string;
	created_at: Date;
	expires_at: Date | null;
	last_used_at: Date | null;
}

const INFO_COLS = 'id, name, hint, created_at, expires_at, last_used_at';

function toInfo(r: InfoRow): ApiKeyInfo {
	return {
		id: parseInt(r.id),
		name: r.name,
		hint: r.hint,
		createdAt: r.created_at.toISOString(),
		expiresAt: r.expires_at?.toISOString() ?? null,
		lastUsedAt: r.last_used_at?.toISOString() ?? null
	};
}

export async function listKeys(userId: number): Promise<ApiKeyInfo[]> {
	const r = await kmQuery<InfoRow>(
		`SELECT ${INFO_COLS} FROM km_api_keys WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
		[userId]
	);
	return r.rows.map(toInfo);
}

export type CreateKeyResult =
	| { ok: true; key: string; info: ApiKeyInfo }
	| { ok: false; reason: 'limit' | 'signed-out' };

/**
 * A new key for the user, whose session must still stand. The account row is locked
 * first: parallel requests cannot pass the limit together, and a reset or disable
 * that ends the session either commits before (then nothing is made) or waits and
 * deletes the new key with the rest.
 */
export async function createKey(
	userId: number,
	sessionToken: string,
	name: string,
	lifetime: KeyLifetime
): Promise<CreateKeyResult> {
	const key = KEY_PREFIX + randomBytes(32).toString('base64url');
	const days = KEY_LIFETIMES[lifetime];
	return kmTransaction(async (c): Promise<CreateKeyResult> => {
		await c.query('SELECT 1 FROM km_users WHERE id = $1 FOR UPDATE', [userId]);
		const s = await c.query(
			'SELECT 1 FROM km_sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > now()',
			[hashToken(sessionToken), userId]
		);
		if (!s.rowCount) return { ok: false, reason: 'signed-out' };
		const n = await c.query<{ n: number }>(
			'SELECT count(*)::int AS n FROM km_api_keys WHERE user_id = $1',
			[userId]
		);
		if (n.rows[0].n >= MAX_KEYS_PER_USER) return { ok: false, reason: 'limit' };
		const r = await c.query<InfoRow>(
			`INSERT INTO km_api_keys (user_id, name, token_hash, hint, expires_at)
			 VALUES ($1, $2, $3, $4, now() + make_interval(days => $5::int))
			 RETURNING ${INFO_COLS}`,
			// make_interval of NULL is NULL: no expiry
			[userId, name, hashToken(key), key.slice(-4), days]
		);
		return { ok: true, key, info: toInfo(r.rows[0]) };
	});
}

/** Deletes the user's own key; the name it had, or null when there is no such key. */
export async function deleteKey(userId: number, id: number): Promise<string | null> {
	const r = await kmQuery<{ name: string }>(
		'DELETE FROM km_api_keys WHERE id = $1 AND user_id = $2 RETURNING name',
		[id, userId]
	);
	return r.rows[0]?.name ?? null;
}
