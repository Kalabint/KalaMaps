import { error, type RequestEvent } from '@sveltejs/kit';
import { proxyFupostaPost } from '$lib/server/fupostaProxy';

/**
 * POST /api/cell-stats  Body: { keys: ["cell:dbin_a:dbin_b", ...], hour? }
 * The distribution half of /api/route-stats: speed CDFs for the cells named,
 * with no geometry involved. The answer for a key does not depend on the route
 * that asked for it, so a caller may hold it; keys the aggregate cannot answer
 * are simply absent, which is the n_floor cut and is worth holding too.
 *
 * AUTHZ: needs a device grant (admins pass); see fupostaProxy.ts.
 */
export const POST = async (event: RequestEvent) => {
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Request body must be JSON');
	}
	const { keys, hour } = body as { keys?: unknown; hour?: unknown };
	if (!Array.isArray(keys) || keys.length === 0) {
		throw error(400, 'keys must be a non-empty array of "cell:dbin_a:dbin_b" strings');
	}
	// Key shape and the cap are validated upstream; its 4xx {error} passes through.
	return proxyFupostaPost(event.locals, '/api/cell-stats', { keys, hour });
};
