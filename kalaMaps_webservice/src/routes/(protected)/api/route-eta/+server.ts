import { fupostaConfig } from '$lib/server/config';
import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';

const FUPOSTA_URL = fupostaConfig.baseUrl + '/api/route-eta';

/**
 * POST /api/route-eta
 * Body: { coords: [[lon, lat], ...] }  — raw OSRM geometry coordinates
 *
 * Proxies to fuposta /api/route-eta which computes:
 *   eta_s, eta_min_s, eta_max_s, p50_speed_kmh, cells_total, cells_matched, confidence
 *
 * All H3 cell computation, direction-bin assignment, mat-view queries, gap-filling,
 * and ETA arithmetic happen in the Python service.
 */
export const POST = async (event: RequestEvent) => {
	const reqId = genReqId();

	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		throw error(400, 'Request body must be JSON');
	}

	const coords = (body as { coords?: unknown })?.coords;
	if (!Array.isArray(coords) || coords.length < 2) {
		throw error(400, 'coords must be an array of at least 2 [lon, lat] pairs');
	}

	logger.debug(`API /route-eta [${reqId}]: ${coords.length} coords`);

	try {
		const res = await fetch(FUPOSTA_URL, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ coords })
		});

		const data = await res.json();

		if (!res.ok) {
			logger.warn(`API /route-eta [${reqId}]: fuposta error ${res.status}`, data);
			return json(data, { status: res.status });
		}

		logger.debug(`API /route-eta [${reqId}]: ok — eta=${data.eta_s}s conf=${data.confidence}`);
		return json(data);
	} catch (e) {
		logger.error(`API /route-eta [${reqId}]: fuposta unreachable`, {
			error: e instanceof Error ? e.message : String(e)
		});
		throw error(502, 'Bad Gateway: statistics service unavailable');
	}
};
