import { error, type RequestEvent } from '@sveltejs/kit';
import { proxyFupostaPost } from '$lib/server/fupostaProxy';

/**
 * POST /api/route-eta  Body: { coords: [[lon, lat], ...] } — raw OSRM geometry.
 * fuposta computes eta_s / eta_min_s / eta_max_s / p50_speed_kmh / confidence;
 * all H3 cell math and gap-filling live in the Python service.
 */
export const POST = async (event: RequestEvent) => {
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Request body must be JSON');
	}
	const { coords, osrm_duration_s, osrm_distance_m } = body as {
		coords?: unknown;
		osrm_duration_s?: unknown;
		osrm_distance_m?: unknown;
	};
	if (!Array.isArray(coords) || coords.length < 2) {
		throw error(400, 'coords must be an array of at least 2 [lon, lat] pairs');
	}
	// osrm_* enable fuposta's OSRM-speed gap fallback; the old proxy silently
	// dropped them, so the fallback never engaged (bp_route_eta.py reads both).
	return proxyFupostaPost(event.locals, '/api/route-eta', {
		coords,
		osrm_duration_s,
		osrm_distance_m
	});
};
