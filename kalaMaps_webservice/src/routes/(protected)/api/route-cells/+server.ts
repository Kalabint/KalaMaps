import { error, type RequestEvent } from '@sveltejs/kit';
import { proxyFupostaPost } from '$lib/server/fupostaProxy';

/**
 * POST /api/route-cells  Body: { coords: [[lon, lat], ...] }
 * The geometry half of /api/route-stats: the polyline unrolled to its ordered
 * H3 cells, each with a cache key and its distance along the line. No database
 * read, measured 4.3 ms for a 6 km trail against ~86 ms for the distributions,
 * so a caller holding distributions by key asks this every rebuild and
 * /api/cell-stats only for what it is missing.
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
	const { coords } = body as { coords?: unknown };
	if (!Array.isArray(coords) || coords.length < 2) {
		throw error(400, 'coords must be an array of at least 2 [lon, lat] pairs');
	}
	return proxyFupostaPost(event.locals, '/api/route-cells', { coords });
};
