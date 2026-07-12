import { error, json, type RequestEvent } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';
import { createShareToken, callerCanAccessDevice } from '$lib/server/security/shareToken';
import { logger } from '$lib/logger';

/**
 * Mint a read-only share token (PUBLIC route — not session-gated). Authorization
 * is the CALLER's own Traccar token: `Authorization: Bearer <traccarToken>`. The
 * caller may mint a token only for a device that token can see (checked live
 * against Traccar). No shared secret, no TOTP.
 *
 * Body: { deviceId:number, viewFrom:string(ISO), viewTo?:string(ISO)|null, ttlSeconds:number }
 * 200:  { token, url, expiresAt }
 */

// Guard rail: a share token cannot outlive this (well past any real use), so a
// fat-fingered ttlSeconds can't mint a de-facto permanent grant.
const MAX_TTL_SECONDS = 366 * 24 * 60 * 60;

function bearer(event: RequestEvent): string | null {
	const h = event.request.headers.get('authorization') ?? '';
	const m = /^Bearer\s+(.+)$/i.exec(h);
	return m ? m[1].trim() : null;
}

export async function POST(event: RequestEvent) {
	const callerToken = bearer(event);
	if (!callerToken) throw error(401, 'Missing Traccar bearer token');

	let body: {
		deviceId?: unknown;
		viewFrom?: unknown;
		viewTo?: unknown;
		ttlSeconds?: unknown;
	};
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}

	const deviceId = Number(body.deviceId);
	if (!Number.isInteger(deviceId) || deviceId <= 0)
		throw error(400, 'deviceId must be a positive integer');

	const viewFrom = new Date(String(body.viewFrom));
	if (isNaN(viewFrom.getTime())) throw error(400, 'viewFrom must be an ISO date');

	// viewTo is optional; null/undefined = live (up to now).
	let viewTo: Date | null = null;
	if (body.viewTo !== undefined && body.viewTo !== null) {
		viewTo = new Date(String(body.viewTo));
		if (isNaN(viewTo.getTime())) throw error(400, 'viewTo must be an ISO date or null');
		if (viewTo.getTime() < viewFrom.getTime()) throw error(400, 'viewTo must not precede viewFrom');
	}

	const ttlSeconds = Number(body.ttlSeconds);
	if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
		throw error(400, 'ttlSeconds must be a positive number');
	if (ttlSeconds > MAX_TTL_SECONDS) throw error(400, `ttlSeconds exceeds max (${MAX_TTL_SECONDS})`);

	if (!(await callerCanAccessDevice(callerToken, deviceId))) {
		throw error(403, 'Not authorized for this device');
	}

	const { token, expiresAt } = await createShareToken({ deviceId, viewFrom, viewTo, ttlSeconds });
	const base = env.PUBLIC_SHARE_BASE || 'https://maps.example.com';
	logger.info('shareToken: minted', { deviceId, expiresAt: expiresAt.toISOString() });

	return json({
		token,
		url: `${base.replace(/\/+$/, '')}/w/${token}`,
		expiresAt: expiresAt.toISOString()
	});
}
