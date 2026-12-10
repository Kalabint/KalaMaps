import { error, json, type RequestEvent } from '@sveltejs/kit';
import {
	createShareToken,
	callerCanAccessDevice,
	shareBase
} from '$lib/server/security/shareToken';
import { enabledRelayServerIds } from '$lib/shared/relayDb';
import { logger } from '$lib/logger';

/**
 * Mint a read-only share token (PUBLIC route — not session-gated). Authorization
 * is the CALLER's own Traccar token: `Authorization: Bearer <traccarToken>`. The
 * caller may mint a token only for a device that token can see (checked live
 * against Traccar). No shared secret, no TOTP.
 *
 * Body: { deviceId:number, serverId?:string, viewFrom:string(ISO), viewTo?:string(ISO)|null,
 *         ttlSeconds?:number|null, secret?:string|null }
 *   secret: optional, free text, non-empty. When set, the /tripshare link asks for it
 *     before showing anything. Stored only as a hash.
 *   serverId: the connection the device belongs to (device ids repeat across
 *     servers). Omitted => the sole enabled connection; with several enabled it is
 *     required (400). The caller's token is checked against that server's Traccar.
 *   ttlSeconds omitted/null => the default window (DEFAULT_TTL_SECONDS); 0 => eternal.
 * 200:  { token, url, expiresAt }   (expiresAt is null when eternal)
 */

// Guard rail: a ttl-bounded token cannot outlive this. Only caps a fat-fingered
// explicit ttlSeconds; eternal is still reachable via an explicit ttlSeconds:0.
const MAX_TTL_SECONDS = 366 * 24 * 60 * 60;

// Default lifetime when the caller specifies no ttl. A share link should expire on
// its own so a leaked URL isn't a forever-live tracker; eternal is now an explicit
// opt-in (ttlSeconds:0), not the default.
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;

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
		serverId?: unknown;
		viewFrom?: unknown;
		viewTo?: unknown;
		ttlSeconds?: unknown;
		secret?: unknown;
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

	// ttlSeconds optional. Omitted/null => the default window (1 week). An explicit
	// 0 => eternal (never expires) — the deliberate opt-out, same convention as the
	// PUT validity endpoint. A positive value is the ttl in seconds (capped).
	let ttlSeconds: number | null = DEFAULT_TTL_SECONDS;
	if (body.ttlSeconds !== undefined && body.ttlSeconds !== null) {
		const t = Number(body.ttlSeconds);
		if (!Number.isFinite(t) || t < 0) throw error(400, 'ttlSeconds must be >= 0 (0 = eternal)');
		if (t > MAX_TTL_SECONDS) throw error(400, `ttlSeconds exceeds max (${MAX_TTL_SECONDS})`);
		ttlSeconds = t === 0 ? null : t;
	}

	let secret: string | null = null;
	if (body.secret !== undefined && body.secret !== null) {
		if (typeof body.secret !== 'string' || body.secret === '')
			throw error(400, 'secret must be a non-empty string');
		secret = body.secret;
	}

	// The device's connection. Without serverId: the sole enabled connection, as
	// before; with several enabled the caller must say which one.
	let serverId: string | null = null;
	if (body.serverId !== undefined && body.serverId !== null) {
		if (typeof body.serverId !== 'string' || body.serverId.trim() === '')
			throw error(400, 'serverId must be a non-empty string');
		serverId = body.serverId.trim();
	} else {
		const enabled = await enabledRelayServerIds();
		if (enabled.length > 1)
			throw error(400, 'serverId is required when more than one connection is enabled');
		serverId = enabled[0] ?? null;
	}

	// serverId null here = no enabled connection: the check below refuses.
	if (!serverId || !(await callerCanAccessDevice(callerToken, deviceId, serverId))) {
		throw error(403, 'Not authorized for this device');
	}

	const { token, expiresAt } = await createShareToken({
		deviceId,
		serverId,
		viewFrom,
		viewTo,
		ttlSeconds,
		secret
	});
	const base = shareBase(event.url);
	logger.info('shareToken: minted', {
		serverId,
		deviceId,
		expiresAt: expiresAt?.toISOString() ?? null,
		protected: secret !== null
	});

	return json({
		token,
		url: `${base}/tripshare/${token}`,
		expiresAt: expiresAt ? expiresAt.toISOString() : null
	});
}
