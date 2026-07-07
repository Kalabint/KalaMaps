import type { RequestEvent } from '@sveltejs/kit';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';

/**
 * GET /api/predict-path?lat=&lon=&course=&steps= — 2-minute predicted trajectory
 * from historical H3 speed + heading data.
 * Response: { segments: [{lon, lat, speed_kmh, heading, eta_s, tier}], horizon_s }
 */
export const GET = (event: RequestEvent) =>
	proxyFupostaGet('/api/predict-path', event.url, {
		required: ['lat', 'lon'],
		optional: ['course', 'steps']
	});
