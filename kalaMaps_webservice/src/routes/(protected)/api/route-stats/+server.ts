import { error, type RequestEvent } from '@sveltejs/kit';
import { proxyFupostaPost } from '$lib/server/fupostaProxy';

/**
 * POST /api/route-stats  Body: { coords: [[lon, lat], ...], mode: "speed" | "fold", hour? }
 * fuposta matches the polyline to H3 cells and returns per-position speed
 * CDFs (mode=speed, optionally filtered to one hour-of-day) or minute-of-hour
 * occupancy folds (mode=fold); all cell math lives in the Python service.
 *
 * AUTHZ: session-gated but NOT device-gated, by design — the response is the
 * device-blind h3 aggregate (see the doctrine note in fupostaProxy.ts).
 */
export const POST = async (event: RequestEvent) => {
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Request body must be JSON');
	}
	const { coords, mode, hour } = body as { coords?: unknown; mode?: unknown; hour?: unknown };
	if (!Array.isArray(coords) || coords.length < 2) {
		throw error(400, 'coords must be an array of at least 2 [lon, lat] pairs');
	}
	// mode/hour semantics are validated upstream; its 4xx {error} passes through.
	return proxyFupostaPost('/api/route-stats', { coords, mode, hour });
};
