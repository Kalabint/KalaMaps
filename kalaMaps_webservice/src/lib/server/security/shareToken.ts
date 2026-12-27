import { createHash, randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/public';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { resolveShareRelay } from '$lib/shared/relayDb';
import { logger } from '$lib/logger';
import { hashPassword, verifyPassword } from '$lib/server/security/password';
import { shareUnlockValid, shareUnlockValue } from '$lib/shared/shareUnlock';

/**
 * Read-only "share tokens": a scoped, expiring grant to view ONE device's track
 * over a fixed window. Mirrors the km_sessions scheme in security/session.ts —
 * the raw token is a random secret, only its sha256 hash is stored, and validity
 * is a `expires_at > now()` predicate. The viewable window (viewFrom..viewTo) is
 * carried on the row and is the sole authority for what the /w route may serve;
 * it is NEVER read from the URL or the client.
 */

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/**
 * Base URL for a /tripshare link. The request origin is right for every ordinary
 * deployment, so it is the default; PUBLIC_SHARE_BASE overrides it when the link
 * must name a different public host than the one that minted it (a proxy in
 * front, or an internal hostname the outside world cannot resolve).
 */
export function shareBase(url: URL): string {
	return (env.PUBLIC_SHARE_BASE || url.origin).replace(/\/+$/, '');
}

export interface ShareTokenScope {
	deviceId: number;
	/**
	 * The connection the device belongs to; null on a link from before links
	 * carried one (served by the sole enabled connection, see resolveShareRelay).
	 */
	serverId: string | null;
	/** Start of the viewable window. */
	viewFrom: Date;
	/** End of the viewable window; null = up to "now" (live). */
	viewTo: Date | null;
	/** scrypt hash of the link's secret; null = the link is not protected. */
	secretHash: string | null;
	/** Whose place names the link shows; null = none. */
	placesUserId: number | null;
}

interface CreateShareTokenArgs {
	deviceId: number;
	/** The connection of the device (device ids repeat across servers). */
	serverId: string;
	viewFrom: Date;
	viewTo: Date | null;
	/**
	 * Token lifetime in seconds (how long the token itself keeps working).
	 * Omitted/null = eternal (never expires) — the default.
	 */
	ttlSeconds?: number | null;
	/** Absolute expiry (a specific date). Takes precedence over ttlSeconds. */
	expiresAt?: Date | null;
	/** Optional secret the viewer must enter first. Free text; stored only as a hash. */
	secret?: string | null;
	/** Show this user's place names; omitted = none. */
	placesUserId?: number | null;
}

/**
 * Mint a token. Returns the raw token (shown once) and its expiry (null =
 * eternal). The row stores the sha256 hash (the lookup key) AND the raw token —
 * the latter solely so the admin panel can re-render the copyable link (an
 * intentional tradeoff). expires_at = now + ttlSeconds, or NULL when no
 * ttl is given (never expires).
 */
export async function createShareToken(
	args: CreateShareTokenArgs
): Promise<{ token: string; expiresAt: Date | null }> {
	const token = randomBytes(32).toString('base64url');
	const expiresAt =
		args.expiresAt != null
			? args.expiresAt
			: args.ttlSeconds != null && args.ttlSeconds > 0
				? new Date(Date.now() + args.ttlSeconds * 1000)
				: null;
	const secretHash = args.secret ? await hashPassword(args.secret) : null;
	await kmQuery(
		`INSERT INTO km_share_tokens
		   (token_hash, token, server_id, device_id, view_from, view_to, expires_at, secret_hash,
		    places_user_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		[
			hashToken(token),
			token,
			args.serverId,
			args.deviceId,
			args.viewFrom,
			args.viewTo,
			expiresAt,
			secretHash,
			args.placesUserId ?? null
		]
	);
	return { token, expiresAt };
}

interface ShareTokenRow {
	device_id: string;
	server_id: string | null;
	view_from: Date;
	view_to: Date | null;
	secret_hash: string | null;
	places_user_id: string | null;
}

/**
 * Resolve a raw token to its scope, or null when unknown, expired or revoked.
 * Validity = not revoked AND (eternal OR not yet past expiry). Read-only: no
 * sliding expiry (a share token's lifetime is fixed at mint / refresh).
 */
export async function validateShareToken(token: string): Promise<ShareTokenScope | null> {
	const r = await kmQuery<ShareTokenRow>(
		`SELECT device_id, server_id, view_from, view_to, secret_hash, places_user_id
		   FROM km_share_tokens
		  WHERE token_hash = $1
		    AND revoked_at IS NULL
		    AND (expires_at IS NULL OR expires_at > now())`,
		[hashToken(token)]
	);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];
	return {
		deviceId: parseInt(row.device_id),
		serverId: row.server_id ?? null,
		viewFrom: row.view_from,
		viewTo: row.view_to,
		secretHash: row.secret_hash ?? null,
		placesUserId: row.places_user_id == null ? null : Number(row.places_user_id)
	};
}

/**
 * Set a link's secret (free text, stored as a scrypt hash) or clear it (null).
 * Setting or clearing invalidates every unlock cookie issued so far (the cookie is
 * keyed by the stored hash). Returns true when the row existed.
 */
export async function setShareTokenSecret(
	tokenHash: string,
	secret: string | null
): Promise<boolean> {
	const r = await kmQuery(`UPDATE km_share_tokens SET secret_hash = $2 WHERE token_hash = $1`, [
		tokenHash,
		secret ? await hashPassword(secret) : null
	]);
	return !!(r.rowCount && r.rowCount > 0);
}

/**
 * The one place a candidate secret is checked. Returns the unlock cookie value on a
 * match, null on a mismatch (or a link without a secret). A per-IP limiter wraps
 * THIS call (the `unlock` action in tripshare/[token]/+page.server.ts).
 */
export async function unlockShare(
	token: string,
	secretHash: string | null,
	candidate: string
): Promise<string | null> {
	if (!secretHash) return null;
	if (!(await verifyPassword(candidate, secretHash))) return null;
	return shareUnlockValue(token, secretHash);
}

/**
 * Whether the request may see this share: true for a link without a secret, else
 * only with a valid unlock cookie value (see shareUnlockCookieName).
 */
export function shareGateOpen(
	token: string,
	scope: Pick<ShareTokenScope, 'secretHash'>,
	cookieValue: string | undefined
): boolean {
	return scope.secretHash === null || shareUnlockValid(token, scope.secretHash, cookieValue);
}

/**
 * Set a token's validity in place: expires_at = the given date, or NULL for
 * eternal (never expires). The viewable window is untouched. Returns true when the
 * row existed (false = unknown token). Callers compute the target date (now+ttl,
 * an absolute date, or null).
 */
export async function setShareTokenExpiry(token: string, expiresAt: Date | null): Promise<boolean> {
	const r = await kmQuery(`UPDATE km_share_tokens SET expires_at = $2 WHERE token_hash = $1`, [
		hashToken(token),
		expiresAt
	]);
	return !!(r.rowCount && r.rowCount > 0);
}

/**
 * Cap a token's viewable window end in place: view_to = the given date, or NULL to
 * (re)open it to live. view_from is untouched, as is expires_at (token validity is a
 * separate axis). Returns true when the row existed (false = unknown token). Used to
 * "close" an open-ended live share into a fixed [view_from..viewTo] trip once the
 * journey ends.
 */
export async function setShareTokenWindowEnd(token: string, viewTo: Date | null): Promise<boolean> {
	const r = await kmQuery(`UPDATE km_share_tokens SET view_to = $2 WHERE token_hash = $1`, [
		hashToken(token),
		viewTo
	]);
	return !!(r.rowCount && r.rowCount > 0);
}

/**
 * The device (and its connection) a token is bound to, ignoring expiry — used to
 * authorize a refresh/revoke against "the device from the existing row" even when
 * the token has lapsed. Returns null when the token is unknown. Does NOT prove
 * validity; use validateShareToken for that.
 */
export async function shareTokenDeviceRef(
	token: string
): Promise<{ deviceId: number; serverId: string | null } | null> {
	const r = await kmQuery<{ device_id: string; server_id: string | null }>(
		'SELECT device_id, server_id FROM km_share_tokens WHERE token_hash = $1',
		[hashToken(token)]
	);
	if (r.rowCount === 0) return null;
	return { deviceId: parseInt(r.rows[0].device_id), serverId: r.rows[0].server_id ?? null };
}

/**
 * Soft-revoke a token so it stops working immediately (validate/shareTokenDevice
 * exclude revoked rows). The row STAYS so the grant can be reactivated later.
 */
export async function revokeShareToken(token: string): Promise<void> {
	await kmQuery('UPDATE km_share_tokens SET revoked_at = now() WHERE token_hash = $1', [
		hashToken(token)
	]);
}

/** Undo a revoke — the token works again (subject to its expiry, if any). */
export async function reactivateShareToken(token: string): Promise<void> {
	await kmQuery('UPDATE km_share_tokens SET revoked_at = NULL WHERE token_hash = $1', [
		hashToken(token)
	]);
}

/**
 * Authorize a mint/refresh/revoke request by the CALLER's own Traccar token: the
 * caller may only manage share tokens for a device their token can see. We ask
 * Traccar directly (GET /devices with the caller's Bearer) and require the device
 * to be in the response — binding minting authority to the caller's Traccar
 * device permissions, with no shared secret of our own. restApiBase comes from
 * the device's connection (serverId), or the sole enabled one when serverId is
 * null (resolveShareRelay). Any failure (no relay, 401, network error, device
 * absent) is a plain "not authorized" → false.
 */
export async function callerCanAccessDevice(
	callerToken: string,
	deviceId: number,
	serverId: string | null
): Promise<boolean> {
	const relay = await resolveShareRelay(serverId);
	if (!relay) {
		logger.warn('shareToken: no Traccar connection to authorize against', { serverId });
		return false;
	}
	try {
		const res = await fetch(`${relay.restApiBase}/devices`, {
			headers: { Authorization: `Bearer ${callerToken}`, Accept: 'application/json' }
		});
		if (!res.ok) return false;
		const body = await res.json();
		if (!Array.isArray(body)) return false;
		return body.some((d) => Number(d?.id) === deviceId);
	} catch (err) {
		logger.warn('shareToken: device authorization call failed', {
			message: err instanceof Error ? err.message : String(err)
		});
		return false;
	}
}
