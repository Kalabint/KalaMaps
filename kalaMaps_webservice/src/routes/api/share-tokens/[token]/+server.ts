import { error, json, type RequestEvent } from '@sveltejs/kit';
import {
	callerCanAccessDevice,
	refreshShareToken,
	revokeShareToken,
	shareTokenDeviceId
} from '$lib/server/security/shareToken';
import { logger } from '$lib/logger';

/**
 * Manage an existing share token (PUBLIC route). Same authorization as minting:
 * the CALLER's Traccar bearer token must be able to see the device the token is
 * bound to (device read from the existing row, never from the request).
 *   PUT    body { ttlSeconds } -> refresh  -> 200 { expiresAt }
 *   DELETE                     -> revoke   -> 204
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

	let body: { ttlSeconds?: unknown };
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}
	const ttlSeconds = Number(body.ttlSeconds);
	if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
		throw error(400, 'ttlSeconds must be a positive number');
	if (ttlSeconds > MAX_TTL_SECONDS) throw error(400, `ttlSeconds exceeds max (${MAX_TTL_SECONDS})`);

	const expiresAt = await refreshShareToken(event.params.token!, ttlSeconds);
	if (!expiresAt) throw error(404, 'Unknown token');
	logger.info('shareToken: refreshed', { expiresAt: expiresAt.toISOString() });
	return json({ expiresAt: expiresAt.toISOString() });
}

export async function DELETE(event: RequestEvent) {
	await authorize(event);
	await revokeShareToken(event.params.token!);
	logger.info('shareToken: revoked');
	return new Response(null, { status: 204 });
}
