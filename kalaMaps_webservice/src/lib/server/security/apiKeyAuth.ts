/**
 * The hooks' path for a request that carries an access key. It replaces the session:
 * the cookie is not looked at, and everything not named in api/catalog.ts is refused,
 * so a route added later is closed to keys until it is listed.
 */
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { keyMayCall, MCP_ROUTE, OBSERVATIONS_ROUTE } from '$lib/server/api/catalog';
import { validateKey } from './apiKeys';
import { rateLimit, rateWait } from './rateLimiter';
import { redactToken } from './redactToken';
import { clientKey } from './requestIdentity';

/**
 * Requests a minute per key, and wrong keys a minute per client address. Reads of the
 * stored observations are large and count apart, so that the server stays free for others.
 */
export const KEY_PER_MIN = 120;
export const BAD_PER_MIN = 30;
export const OBSERVATIONS_PER_MIN = 20;
const MINUTE_MS = 60_000;

function refuse(
	status: number,
	code: string,
	message: string,
	headers: Record<string, string> = {}
): Response {
	return new Response(JSON.stringify({ error: code, message }), {
		status,
		headers: { 'content-type': 'application/json', ...headers }
	});
}

/** Counts one read of observations: 0, or the seconds to wait. */
export const observationsWait = (keyId: number): number =>
	rateLimit('apikey-observations', String(keyId), OBSERVATIONS_PER_MIN, MINUTE_MS);

const tooMany = (waitS: number) =>
	refuse(429, 'too_many_requests', `Too many requests. Try again in ${waitS} s.`, {
		'retry-after': String(waitS)
	});

/** 401 where only a key will do and none was sent. */
export const keyRequired = () =>
	refuse(401, 'key_required', 'Send an access key: Authorization: Bearer kmk_...', {
		'www-authenticate': 'Bearer realm="KalaMaps"'
	});

export async function keyAuth(
	event: RequestEvent,
	resolve: (event: RequestEvent) => Response | Promise<Response>,
	key: string
): Promise<Response> {
	const path = event.url.pathname;
	if (!path.startsWith('/api/')) {
		return refuse(403, 'key_not_allowed', 'Access keys work under /api/ only.');
	}
	// An MCP tool's own call of an endpoint is checked like any other, but it is one
	// request of the caller's, already counted.
	const counted = !event.isSubRequest;
	const client = clientKey(event);
	if (counted) {
		const wait = rateWait('apikey-bad', client, BAD_PER_MIN);
		if (wait) return tooMany(wait);
	}

	let found;
	try {
		found = await validateKey(key);
	} catch (err) {
		logger.error('Access key validation error', {
			error: err instanceof Error ? err.message : String(err)
		});
		return refuse(503, 'auth_unavailable', 'Authentication is temporarily unavailable.');
	}
	if (!found) {
		logger.warn('Access key refused', { path: redactToken(path) });
		const wait = counted ? rateLimit('apikey-bad', client, BAD_PER_MIN, MINUTE_MS) : 0;
		if (wait) return tooMany(wait);
		return refuse(401, 'invalid_key', 'The access key is unknown, deleted or expired.', {
			'www-authenticate': 'Bearer realm="KalaMaps", error="invalid_token"'
		});
	}

	if (counted) {
		const wait =
			event.route.id === OBSERVATIONS_ROUTE
				? observationsWait(found.keyId)
				: rateLimit('apikey', String(found.keyId), KEY_PER_MIN, MINUTE_MS);
		if (wait) return tooMany(wait);
	}

	const { method } = event.request;
	// Streamable HTTP without a stream: the MCP endpoint has no GET or DELETE.
	if (event.route.id === MCP_ROUTE && method !== 'POST') {
		return refuse(405, 'method_not_allowed', 'Send MCP messages with POST.', { allow: 'POST' });
	}
	if (!keyMayCall(method, event.route.id, event.params)) {
		return refuse(
			403,
			'key_not_allowed',
			'Access keys may only read. This endpoint is not open to them; see /api/openapi.json.'
		);
	}

	event.locals.user = found.user;
	event.locals.apiKey = { id: found.keyId };
	return resolve(event);
}
