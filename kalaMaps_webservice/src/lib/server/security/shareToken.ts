import { createHash, randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/public';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { resolveShareRelay } from '$lib/shared/relayDb';
import {
	isLiveWindow,
	parseShows,
	shareCircles,
	SHARE_CIRCLE_SQL,
	type Circle,
	SHARE_ALIVE_SQL,
	SHARE_HELD_SQL,
	type ShareShows
} from '$lib/shared/shareRules';
import { publishShareChange } from '$lib/shared/shareBus';
import type { OwnShare } from '$lib/shared/shareRequest';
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
 * Base URL for a /tripshare link: PUBLIC_SHARE_BASE when the link must name one
 * public host. Without it a browser gets '' (a bare path, resolved against the
 * address it uses, lib/share/labels shareHref): the request's own origin claims
 * https on a plain-http server unless ORIGIN is set. A caller with no browser
 * passes the request's URL to fall back on.
 */
export function shareBase(url?: URL): string {
	return (env.PUBLIC_SHARE_BASE || url?.origin || '').replace(/\/+$/, '');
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
	/** Who made the link; null = no account (see km_share_tokens.created_by). */
	createdBy: number | null;
	/** The maker's switches. */
	shows: ShareShows;
	/** The maker's Privacy circle, when the link applies it. */
	around: Circle[];
	/** When the link runs out, by its own end or its maker's account; null = no date. */
	endsAt: Date | null;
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
	/** The account making the link: it then works only while that account holds the device. */
	createdBy?: number | null;
	/** Switches; omitted = a link without them (parseShows(null)). */
	shows?: ShareShows;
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
		    places_user_id, created_by, shows)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
		[
			hashToken(token),
			token,
			args.serverId,
			args.deviceId,
			args.viewFrom,
			args.viewTo,
			expiresAt,
			secretHash,
			args.placesUserId ?? null,
			args.createdBy ?? null,
			args.shows ? JSON.stringify(args.shows) : null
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
	created_by: string | null;
	shows: unknown;
	circle: unknown;
	ends_at: Date | null;
}

/**
 * Resolve a raw token to its scope, or null when unknown or over.
 * Validity (SHARE_ALIVE_SQL) = not revoked AND (eternal OR not yet past expiry) AND
 * its maker still holds the device. Read-only: no
 * sliding expiry (a share token's lifetime is fixed at mint / refresh).
 */
export async function validateShareToken(token: string): Promise<ShareTokenScope | null> {
	const r = await kmQuery<ShareTokenRow>(
		`SELECT t.device_id, t.server_id, t.view_from, t.view_to, t.secret_hash, t.places_user_id,
		        t.created_by, t.shows, ${SHARE_CIRCLE_SQL} AS circle,
		        LEAST(t.expires_at,
		              (SELECT u.expires_at FROM km_users u WHERE u.id = t.created_by)) AS ends_at
		   FROM km_share_tokens t
		  WHERE t.token_hash = $1 AND ${SHARE_ALIVE_SQL}`,
		[hashToken(token)]
	);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];
	const shows = parseShows(row.shows);
	return {
		deviceId: parseInt(row.device_id),
		serverId: row.server_id ?? null,
		viewFrom: row.view_from,
		viewTo: row.view_to,
		secretHash: row.secret_hash ?? null,
		placesUserId: row.places_user_id == null ? null : Number(row.places_user_id),
		createdBy: row.created_by == null ? null : Number(row.created_by),
		shows,
		around: shareCircles(shows, row.circle),
		endsAt: row.ends_at ?? null
	};
}

/**
 * Whether a token that did not validate names a link that is over (the page says
 * so) rather than none. The token is 256 random bits, so the difference tells
 * nothing to anyone who does not hold the link.
 */
export async function shareTokenOver(token: string): Promise<boolean> {
	const r = await kmQuery('SELECT 1 FROM km_share_tokens WHERE token_hash = $1', [
		hashToken(token)
	]);
	return !!r.rowCount;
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
	publishShareChange();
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
	publishShareChange();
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
	publishShareChange();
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
	publishShareChange();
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

/**
 * End for good this account's links to devices it no longer holds: the lookup
 * already refuses them, this keeps a device granted again from bringing them back.
 * Only the account that was edited: a lapsed one, whose links are merely refused,
 * must get them back with a later expiry date.
 */
export async function endSharesWithoutRight(userId: number): Promise<void> {
	await kmQuery(
		`UPDATE km_share_tokens t SET revoked_at = now()
		  WHERE t.created_by = $1 AND t.revoked_at IS NULL AND NOT ${SHARE_HELD_SQL}`,
		[userId]
	);
	publishShareChange();
}

/** The links one account made, newest first. */
export async function listOwnShares(userId: number, base: string): Promise<OwnShare[]> {
	const r = await kmQuery<{
		token_hash: string;
		token: string;
		server_id: string;
		device_id: string;
		name: string | null;
		view_from: Date;
		view_to: Date | null;
		expires_at: Date | null;
		alive: boolean;
		protected: boolean;
	}>(
		`SELECT t.token_hash, t.token, t.server_id, t.device_id, d.name, t.view_from, t.view_to,
		        t.expires_at, (${SHARE_ALIVE_SQL}) AS alive,
		        (t.secret_hash IS NOT NULL) AS protected
		   FROM km_share_tokens t
		   LEFT JOIN km_devices d ON d.server_id = t.server_id AND d.device_id = t.device_id
		  WHERE t.created_by = $1
		  ORDER BY t.created_at DESC`,
		[userId]
	);
	return r.rows.map((row) => ({
		id: row.token_hash,
		serverId: row.server_id,
		deviceId: Number(row.device_id),
		deviceName: row.name,
		from: row.view_from.getTime(),
		to: row.view_to?.getTime() ?? null,
		expiresAt: row.expires_at?.getTime() ?? null,
		live: isLiveWindow(row.view_to),
		over: !row.alive,
		protected: row.protected,
		url: `${base}/tripshare/${row.token}`
	}));
}

/**
 * The maker's own "end": a working link stops, one that is already over is
 * removed. null when the account made no link of this id.
 */
export async function endOwnShare(userId: number, id: string): Promise<'ended' | 'removed' | null> {
	const ended = await kmQuery(
		`UPDATE km_share_tokens t SET revoked_at = now()
		  WHERE t.token_hash = $1 AND t.created_by = $2 AND ${SHARE_ALIVE_SQL}`,
		[id, userId]
	);
	if (ended.rowCount) {
		publishShareChange();
		return 'ended';
	}
	const gone = await kmQuery(
		'DELETE FROM km_share_tokens WHERE token_hash = $1 AND created_by = $2',
		[id, userId]
	);
	return gone.rowCount ? 'removed' : null;
}
