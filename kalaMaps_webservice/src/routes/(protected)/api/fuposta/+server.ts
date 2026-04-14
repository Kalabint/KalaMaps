import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';

/**
 * GET /protected/api/fuposta
 * Acts as a proxy to the future_position_stats Python service.
 * It forwards the lat, lon, and course parameters and returns the
 * response from the Python service directly to the client.
 */
export const GET = async (event: RequestEvent) => {
	const { url } = event;
	const reqId = Math.random().toString(36).substring(2, 8);
	logger.debug(`API /fuposta PROXY START [${reqId}]`);

	// --- 1. Get Parameters from the original request ---
	const lat = url.searchParams.get('lat');
	const lon = url.searchParams.get('lon');
	const course = url.searchParams.get('course');
	const detail = url.searchParams.get('detail');

	if (!lat || !lon) {
		logger.warn(`API /fuposta PROXY [${reqId}]: Missing lat/lon parameters.`);
		throw error(400, 'Missing required parameters: lat and lon');
	}

	// --- 2. Construct the URL for the Python service ---
	const pythonServiceUrl = new URL('http://future_position_stats:5000/api/query');
	pythonServiceUrl.searchParams.append('lat', lat);
	pythonServiceUrl.searchParams.append('lon', lon);
	if (course) pythonServiceUrl.searchParams.append('course', course);
	if (detail) pythonServiceUrl.searchParams.append('detail', detail);

	logger.debug(`API /fuposta PROXY [${reqId}]: Calling Python service`, { url: pythonServiceUrl.toString() });

	// --- 3. Call the Python service and proxy the response ---
	try {
		const pythonServiceResponse = await fetch(pythonServiceUrl.toString());

		// Read the response body as JSON
		const responseData = await pythonServiceResponse.json();

		if (!pythonServiceResponse.ok) {
			logger.error(`API /fuposta PROXY [${reqId}]: Python service returned an error.`, {
				status: pythonServiceResponse.status,
				statusText: pythonServiceResponse.statusText,
				body: responseData
			});
			return json(responseData, { status: pythonServiceResponse.status });
		}

		logger.debug(`API /fuposta PROXY [${reqId}]: Success, returning data from Python service.`);
		return json(responseData);

	} catch (e: any) {
		logger.error(`API /fuposta PROXY [${reqId}]: Failed to fetch from Python service.`, {
			error: e.message,
			url: pythonServiceUrl.toString()
		});
		throw error(502, 'Bad Gateway: Could not connect to statistics service');
	}
};
