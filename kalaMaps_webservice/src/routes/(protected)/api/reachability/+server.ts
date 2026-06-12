import { fupostaConfig } from '$lib/server/config';
import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';

/**
 * GET /api/reachability?lat=&lon=&minutes=
 * Proxy to the fuposta Python service /api/reachability endpoint.
 * Returns H3 res-10 cells reachable within the given travel-time budget.
 */
export const GET = async (event: RequestEvent) => {
	const { url } = event;
	const reqId = genReqId();

	const lat = url.searchParams.get('lat');
	const lon = url.searchParams.get('lon');
	const minutes = url.searchParams.get('minutes');

	if (!lat || !lon) {
		throw error(400, 'Missing required parameters: lat and lon');
	}

	const upstream = new URL(fupostaConfig.baseUrl + '/api/reachability');
	upstream.searchParams.set('lat', lat);
	upstream.searchParams.set('lon', lon);
	if (minutes) upstream.searchParams.set('minutes', minutes);

	logger.debug(`API /reachability PROXY [${reqId}]`, { url: upstream.toString() });

	try {
		const res = await fetch(upstream.toString());
		const data = await res.json();

		if (!res.ok) {
			logger.error(`API /reachability PROXY [${reqId}]: upstream error`, {
				status: res.status,
				data
			});
			return json(data, { status: res.status });
		}

		return json(data);
	} catch (e) {
		logger.error(`API /reachability PROXY [${reqId}]: fetch failed`, {
			error: e instanceof Error ? e.message : String(e)
		});
		throw error(502, 'Bad Gateway: could not reach statistics service');
	}
};
