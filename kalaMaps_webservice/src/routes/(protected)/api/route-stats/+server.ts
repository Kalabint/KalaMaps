import { error, type RequestEvent } from '@sveltejs/kit';
import { proxyFupostaPost } from '$lib/server/fupostaProxy';

/**
 * POST /api/route-stats  Body: { coords: [[lon, lat], ...], mode: "speed" | "fold", hour?, fold?, tz?,
 *                                 accel?, hour_fallback? }
 * fuposta matches the polyline to H3 cells and returns per-position speed
 * CDFs (mode=speed, optionally filtered to one hour-of-day) or occupancy folds
 * (mode=fold; fold "hour" minute-of-hour, "day" local time of day, "week" local
 * hour of week, tz an IANA zone); all cell math lives in the Python service.
 * Speed mode only: accel adds each position's signed-acceleration CDF (`acdf` at
 * `accel_edges`); hour_fallback reads `hour` only where the cell supports it and
 * all hours elsewhere (rows from the hour carry hour: true).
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
	const { coords, mode, hour, fold, tz, accel, hour_fallback } = body as {
		coords?: unknown;
		mode?: unknown;
		hour?: unknown;
		fold?: unknown;
		tz?: unknown;
		accel?: unknown;
		hour_fallback?: unknown;
	};
	if (!Array.isArray(coords) || coords.length < 2) {
		throw error(400, 'coords must be an array of at least 2 [lon, lat] pairs');
	}
	// mode/hour/fold/tz are validated upstream; its 4xx {error} passes through.
	return proxyFupostaPost('/api/route-stats', {
		coords,
		mode,
		hour,
		fold,
		tz,
		accel: accel === true,
		hour_fallback: hour_fallback === true
	});
};
