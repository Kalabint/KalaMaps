import { error, json, type RequestEvent } from '@sveltejs/kit';
import {
	callerCanAccessDevice,
	setShareTokenExpiry,
	revokeShareToken,
	shareTokenDeviceId
} from '$lib/server/security/shareToken';
import { logger } from '$lib/logger';

/**
 * Manage an existing share token (PUBLIC route). Same authorization as minting:
 * the CALLER's Traccar bearer token must be able to see the device the token is
 * bound to (device read from the existing row, never from the request).
 *   PUT    body { ttlSeconds? | expiresAt? } -> set validity -> 200 { expiresAt }
 *          ttlSeconds > 0 => now+ttl; ttlSeconds 0 or empty body => eternal (null);
 *          expiresAt (ISO, future) => that exact date. expiresAt is null when eternal.
 *   DELETE                                   -> revoke (soft) -> 204
 */

const MAX_TTL_SECONDS = 366 * 24 * 60 * 60;

function bearer(event: RequestEvent): string | null {
	const h = event.request.headers.get('authorization') ?? '';
	const m = /^Bearer\s+(.+)$/i.exec(h);
	return m ? m[1].trim() : null;
}

/** Shared gate: valid bearer + caller may see the token's device. Returns nothing;
 *  throws the right HTTP error otherwise. */
async function authorize(event: RequestEvent): Promise<void> {
	const callerToken = bearer(event);
	if (!callerToken) throw error(401, 'Missing Traccar bearer token');
	const deviceId = await shareTokenDeviceId(event.params.token!);
	if (deviceId === null) throw error(404, 'Unknown token');
	if (!(await callerCanAccessDevice(callerToken, deviceId))) {
		throw error(403, 'Not authorized for this device');
	}
}

export async function PUT(event: RequestEvent) {
	await authorize(event);

	let body: { ttlSeconds?: unknown; expiresAt?: unknown };
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}

	// Target expiry: an absolute date wins; else ttlSeconds (>0 = now+ttl, 0 = eternal);
	// else (neither given) = eternal. NULL = never expires.
	let expiresAt: Date | null = null;
	if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
		const d = new Date(String(body.expiresAt));
		if (isNaN(d.getTime())) throw error(400, 'expiresAt must be an ISO date');
		if (d.getTime() <= Date.now()) throw error(400, 'expiresAt must be in the future');
		expiresAt = d;
	} else if (body.ttlSeconds !== undefined && body.ttlSeconds !== null) {
		const ttl = Number(body.ttlSeconds);
		if (!Number.isFinite(ttl) || ttl < 0) throw error(400, 'ttlSeconds must be >= 0 (0 = eternal)');
		if (ttl > MAX_TTL_SECONDS) throw error(400, `ttlSeconds exceeds max (${MAX_TTL_SECONDS})`);
		expiresAt = ttl > 0 ? new Date(Date.now() + ttl * 1000) : null;
	}

	const ok = await setShareTokenExpiry(event.params.token!, expiresAt);
	if (!ok) throw error(404, 'Unknown token');
	logger.info('shareToken: validity set', { expiresAt: expiresAt?.toISOString() ?? null });
	return json({ expiresAt: expiresAt ? expiresAt.toISOString() : null });
}

export async function DELETE(event: RequestEvent) {
	await authorize(event);
	await revokeShareToken(event.params.token!);
	logger.info('shareToken: revoked');
	return new Response(null, { status: 204 });
}
