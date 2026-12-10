import type { RequestEvent } from '@sveltejs/kit';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';

/** GET /api/reachability?lat=&lon=&minutes= — H3 res-10 cells reachable in the budget. */
export const GET = (event: RequestEvent) =>
	proxyFupostaGet(
		event.locals,
		'/api/reachability',
		event.url,
		{
			required: ['lat', 'lon'],
			optional: ['minutes']
		},
		// The flood is expensive; if the client cancels (a newer click supersedes it)
		// abort the upstream too so the fuposta queue drains instead of computing dead work.
		event.request.signal
	);
