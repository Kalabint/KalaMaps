import { error, json, type RequestEvent } from '@sveltejs/kit';
import {
	callerCanAccessDevice,
	setShareTokenExpiry,
	setShareTokenWindowEnd,
	revokeShareToken,
	shareTokenDeviceRef
} from '$lib/server/security/shareToken';
import { logger } from '$lib/logger';

/**
 * Manage an existing share token (PUBLIC route). Same authorization as minting:
 * the CALLER's Traccar bearer token must be able to see the device the token is
 * bound to (device and its connection read from the existing row, never from the
 * request; a row without a connection is checked against the sole enabled one).
 *   PUT    body { ttlSeconds? | expiresAt? | viewTo? } -> 200 { viewTo?, expiresAt? }
 *          At least one field is required; each axis updates ONLY when its field is
 *          present, independently:
 *            validity   - expiresAt (ISO, future) => that date; else ttlSeconds
 *                         (>0 => now+ttl, 0 => eternal/null).
 *            window end - viewTo (ISO) => cap the trip end there; null => reopen to live.
 *          A returned field appears only when that axis was changed.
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
	const ref = await shareTokenDeviceRef(event.params.token!);
	if (ref === null) throw error(404, 'Unknown token');
	if (!(await callerCanAccessDevice(callerToken, ref.deviceId, ref.serverId))) {
		throw error(403, 'Not authorized for this device');
	}
}

export async function PUT(event: RequestEvent) {
	await authorize(event);

	let body: { ttlSeconds?: unknown; expiresAt?: unknown; viewTo?: unknown };
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}

	const hasViewTo = 'viewTo' in body && body.viewTo !== undefined;
	const hasExpiry =
		(body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') ||
		(body.ttlSeconds !== undefined && body.ttlSeconds !== null);
	if (!hasViewTo && !hasExpiry) throw error(400, 'Provide viewTo and/or ttlSeconds|expiresAt');

	// Window end: viewTo ISO => cap the trip end there; null => reopen to live.
	let viewToOut: Date | null | undefined;
	if (hasViewTo) {
		let vt: Date | null = null;
		if (body.viewTo !== null) {
			const d = new Date(String(body.viewTo));
			if (isNaN(d.getTime())) throw error(400, 'viewTo must be an ISO date or null');
			vt = d;
		}
		if (!(await setShareTokenWindowEnd(event.params.token!, vt))) throw error(404, 'Unknown token');
		viewToOut = vt;
	}

	// Validity: absolute date wins; else ttlSeconds (>0 = now+ttl, 0 = eternal).
	let expiresOut: Date | null | undefined;
	if (hasExpiry) {
		let expiresAt: Date | null = null;
		if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
			const d = new Date(String(body.expiresAt));
			if (isNaN(d.getTime())) throw error(400, 'expiresAt must be an ISO date');
			if (d.getTime() <= Date.now()) throw error(400, 'expiresAt must be in the future');
			expiresAt = d;
		} else {
			const ttl = Number(body.ttlSeconds);
			if (!Number.isFinite(ttl) || ttl < 0)
				throw error(400, 'ttlSeconds must be >= 0 (0 = eternal)');
			if (ttl > MAX_TTL_SECONDS) throw error(400, `ttlSeconds exceeds max (${MAX_TTL_SECONDS})`);
			expiresAt = ttl > 0 ? new Date(Date.now() + ttl * 1000) : null;
		}
		if (!(await setShareTokenExpiry(event.params.token!, expiresAt)))
			throw error(404, 'Unknown token');
		expiresOut = expiresAt;
	}

	logger.info('shareToken: updated', {
		viewTo: viewToOut === undefined ? '(unchanged)' : (viewToOut?.toISOString() ?? null),
		expiresAt: expiresOut === undefined ? '(unchanged)' : (expiresOut?.toISOString() ?? null)
	});
	return json({
		...(viewToOut === undefined ? {} : { viewTo: viewToOut ? viewToOut.toISOString() : null }),
		...(expiresOut === undefined ? {} : { expiresAt: expiresOut ? expiresOut.toISOString() : null })
	});
}

export async function DELETE(event: RequestEvent) {
	await authorize(event);
	await revokeShareToken(event.params.token!);
	logger.info('shareToken: revoked');
	return new Response(null, { status: 204 });
}
