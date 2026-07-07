import type { RequestEvent } from '@sveltejs/kit';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';

/** GET /api/reachability?lat=&lon=&minutes= — H3 res-10 cells reachable in the budget. */
export const GET = (event: RequestEvent) =>
	proxyFupostaGet('/api/reachability', event.url, {
		required: ['lat', 'lon'],
		optional: ['minutes']
	});
