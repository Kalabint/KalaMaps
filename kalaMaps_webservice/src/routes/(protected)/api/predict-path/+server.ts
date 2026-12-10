import type { RequestEvent } from '@sveltejs/kit';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';

/**
 * GET /api/predict-path?lat=&lon=&course=&speed=&horizon=&steps= — predicted
 * trajectory from historical H3 speed + heading data. speed (km/h) seeds the
 * integrator; horizon is seconds, default 120, max 300 (bp_predict_path.py).
 * Response: { segments: [{lon, lat, speed_kmh, heading, eta_s, tier}], horizon_s }
 */
export const GET = (event: RequestEvent) =>
	proxyFupostaGet(event.locals, '/api/predict-path', event.url, {
		required: ['lat', 'lon'],
		optional: ['course', 'speed', 'horizon', 'steps']
	});
