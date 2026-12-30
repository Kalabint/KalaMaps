import type { RequestEvent } from '@sveltejs/kit';
import { clientGone } from '$lib/server/clientGone';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';

/** GET /api/fuposta?lat=&lon=&course=&detail= — per-cell speed stats (fuposta /api/query). */
export async function GET(event: RequestEvent): Promise<Response> {
	const gone = clientGone(event);
	try {
		return await proxyFupostaGet(
			event.locals,
			'/api/query',
			event.url,
			{
				required: ['lat', 'lon'],
				optional: ['course', 'detail']
			},
			gone.signal
		);
	} catch (e) {
		// The client went away: nobody reads the answer.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		throw e;
	} finally {
		gone.done();
	}
}
