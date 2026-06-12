import { fupostaConfig } from '$lib/server/config';
import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';

const FUPOSTA_URL = fupostaConfig.baseUrl + '/api/predict-path';

/**
 * GET /api/predict-path?lat=&lon=&course=&steps=
 *
 * Proxies to fuposta /api/predict-path which returns a 2-minute predicted
 * trajectory based on historical H3 speed + heading data.
 *
 * Response: { segments: [{lon, lat, speed_kmh, heading, eta_s, tier}], horizon_s }
 */
export const GET = async (event: RequestEvent) => {
	const { url } = event;
	const reqId = genReqId();

	const lat = url.searchParams.get('lat');
	const lon = url.searchParams.get('lon');
	const course = url.searchParams.get('course');
	const steps = url.searchParams.get('steps');

	if (!lat || !lon) {
		throw error(400, 'lat and lon are required');
	}

	const target = new URL(FUPOSTA_URL);
	target.searchParams.set('lat', lat);
	target.searchParams.set('lon', lon);
	if (course) target.searchParams.set('course', course);
	if (steps) target.searchParams.set('steps', steps);

	logger.debug(`API /predict-path [${reqId}]: ${lat},${lon} course=${course ?? 'none'}`);

	try {
		const res = await fetch(target.toString());
		const data = await res.json();

		if (!res.ok) {
			logger.warn(`API /predict-path [${reqId}]: fuposta error ${res.status}`, data);
			return json(data, { status: res.status });
		}

		logger.debug(`API /predict-path [${reqId}]: ok — ${data.segments?.length ?? 0} segments`);
		return json(data);
	} catch (e) {
		logger.error(`API /predict-path [${reqId}]: fuposta unreachable`, {
			error: e instanceof Error ? e.message : String(e)
		});
		throw error(502, 'Bad Gateway: statistics service unavailable');
	}
};
