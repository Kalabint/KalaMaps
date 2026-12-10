import type { RequestEvent } from '@sveltejs/kit';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';

/** GET /api/fuposta?lat=&lon=&course=&detail= — per-cell speed stats (fuposta /api/query). */
export const GET = (event: RequestEvent) =>
	proxyFupostaGet(event.locals, '/api/query', event.url, {
		required: ['lat', 'lon'],
		optional: ['course', 'detail']
	});
