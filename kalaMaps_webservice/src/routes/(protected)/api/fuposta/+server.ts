import { fupostaConfig } from '$lib/server/config';
import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';

export const GET = async (event: RequestEvent) => {
	const { url } = event;
	const reqId = genReqId();

	const lat = url.searchParams.get('lat');
	const lon = url.searchParams.get('lon');
	const course = url.searchParams.get('course');
	const detail = url.searchParams.get('detail');

	if (!lat || !lon) {
		throw error(400, 'Missing required parameters: lat and lon');
	}

	const target = new URL(fupostaConfig.baseUrl + '/api/query');
	target.searchParams.append('lat', lat);
	target.searchParams.append('lon', lon);
	if (course) target.searchParams.append('course', course);
	if (detail) target.searchParams.append('detail', detail);

	logger.debug(`API /fuposta [${reqId}]`, { url: target.toString() });

	try {
		const res = await fetch(target.toString());
		const data = await res.json();

		if (!res.ok) {
			logger.error(`API /fuposta [${reqId}]: upstream error`, { status: res.status, data });
			return json(data, { status: res.status });
		}

		return json(data);
	} catch (e) {
		logger.error(`API /fuposta [${reqId}]: fetch failed`, {
			error: e instanceof Error ? e.message : String(e)
		});
		throw error(502, 'Bad Gateway: Could not connect to statistics service');
	}
};
