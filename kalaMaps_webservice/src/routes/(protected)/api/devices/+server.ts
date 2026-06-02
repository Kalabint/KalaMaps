import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { traccarConfig } from '$lib/config';
import type { TraccarDevice } from '$lib/server/traccarAuth';

export async function GET(event: RequestEvent) {
	const { locals, fetch: svelteFetch } = event;
	const reqId = genReqId();
	logger.debug(`API /api/devices [${reqId}]`, { userId: locals.user?.sub });

	const traccarToken = locals.traccarToken!;
	const targetUrl = `${traccarConfig.apiUrl}/devices`;

	let traccarResponse;
	try {
		traccarResponse = await svelteFetch(targetUrl, {
			headers: { Authorization: `Bearer ${traccarToken}`, Accept: 'application/json' }
		});
	} catch (fetchError) {
		logger.error(`API /api/devices [${reqId}]: fetch failed`, {
			message: fetchError instanceof Error ? fetchError.message : String(fetchError),
			url: targetUrl
		});
		throw error(502, 'Bad Gateway: Could not connect to Traccar API');
	}

	if (!traccarResponse.ok) {
		const body = await traccarResponse.text().catch(() => '');
		logger.warn(`API /api/devices [${reqId}]: Traccar non-OK`, {
			status: traccarResponse.status,
			body: body.substring(0, 200)
		});
		const statusCode =
			traccarResponse.status >= 400 && traccarResponse.status < 600 ? traccarResponse.status : 502;
		throw error(statusCode, `Traccar API Error: ${traccarResponse.statusText}`);
	}

	let devicesData: TraccarDevice[];
	try {
		devicesData = await traccarResponse.json();
	} catch {
		throw error(500, 'Internal Server Error: Invalid response from Traccar API');
	}

	if (!Array.isArray(devicesData)) {
		throw error(500, 'Internal Server Error: Unexpected response format from Traccar API');
	}

	const frontendDevices = devicesData
		.filter((device) => device && typeof device.id === 'number' && !isNaN(device.id))
		.map((device) => ({
			id: device.id,
			name: device.name ?? `Device ${device.id}`,
			disabled: device.disabled ?? false
		}));

	logger.debug(`API /api/devices [${reqId}]: ok`, { count: frontendDevices.length });
	return json(frontendDevices);
}
