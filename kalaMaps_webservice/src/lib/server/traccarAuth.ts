import type { RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { traccarConfig } from '$lib/config';
import { sessionCache } from '$lib/server/sessionCache';

export interface TraccarDevice {
	id: number;
	name?: string;
	uniqueId?: string;
	disabled?: boolean;
}

export interface AuthResult {
	authorized: boolean;
	reason?: string;
	allowedDeviceIds?: number[];
}

/**
 * Verifies the user's Traccar token and returns the device IDs they are
 * authorized to see. Uses sessionCache to avoid re-fetching on every request.
 *
 * If no `device_ids` query param is present, all authorized IDs are returned.
 * If `device_ids` is present, the result is intersected with the authorized set.
 */
export async function authenticateAndAuthorize(
	event: RequestEvent,
	fetchFn: typeof fetch
): Promise<AuthResult> {
	const reqId = genReqId();
	const { locals } = event;

	if (!locals.traccarToken) {
		logger.warn(`Auth [${reqId}]: Missing Traccar token in locals`, {
			userId: locals.user?.sub
		});
		return { authorized: false, reason: 'Missing Traccar token in session' };
	}

	const traccarToken = locals.traccarToken;
	const cacheKey = traccarToken;
	logger.debug(`Auth START [${reqId}]`, { userId: locals.user?.sub });

	const { data: cachedData, needsDeviceRefresh } = sessionCache.get(cacheKey);
	let trulyAuthorizedIdsSet: Set<number> | null = null;

	if (cachedData?.authorizedDeviceIds && !needsDeviceRefresh) {
		logger.debug(`Auth [${reqId}]: Using cached device IDs`, {
			count: cachedData.authorizedDeviceIds.length
		});
		trulyAuthorizedIdsSet = new Set(cachedData.authorizedDeviceIds);
	} else {
		logger.debug(`Auth [${reqId}]: Cache miss or device refresh needed. Fetching from Traccar...`, {
			hasCachedData: !!cachedData,
			needsDeviceRefresh
		});

		try {
			const traccarResponse = await fetchFn(`${traccarConfig.apiUrl}/devices`, {
				method: 'GET',
				headers: { Authorization: `Bearer ${traccarToken}`, Accept: 'application/json' }
			});

			if (!traccarResponse.ok) {
				logger.warn(`Auth [${reqId}]: Traccar /devices call failed`, {
					status: traccarResponse.status,
					statusText: traccarResponse.statusText
				});
				return {
					authorized: false,
					reason: `Failed to fetch authorized devices: ${traccarResponse.statusText}`
				};
			}

			const devicesData: TraccarDevice[] = await traccarResponse.json();
			if (!Array.isArray(devicesData)) {
				logger.error(`Auth [${reqId}]: Traccar /devices response was not an array.`);
				return { authorized: false, reason: 'Invalid response format from authorization server' };
			}

			const fetchedDeviceIds = devicesData.map((d) => d.id).filter((id) => typeof id === 'number');
			trulyAuthorizedIdsSet = new Set(fetchedDeviceIds);
			logger.debug(`Auth [${reqId}]: Fetched authorized device IDs from Traccar`, {
				count: trulyAuthorizedIdsSet.size
			});

			sessionCache.setDeviceIds(cacheKey, fetchedDeviceIds);
		} catch (fetchError) {
			logger.error(`Auth [${reqId}]: Error fetching authorized devices from Traccar`, {
				message: fetchError instanceof Error ? fetchError.message : String(fetchError)
			});
			return {
				authorized: false,
				reason: 'Could not connect to authorization server to verify devices'
			};
		}
	}

	if (trulyAuthorizedIdsSet === null) {
		logger.error(`Auth [${reqId}]: Failed to determine authorized devices.`);
		return { authorized: false, reason: 'Internal error verifying device authorization' };
	}

	const requestedDeviceIdsStr = event.url.searchParams.get('device_ids');
	if (!requestedDeviceIdsStr) {
		logger.debug(`Auth [${reqId}]: No device_ids param, returning all authorized`, {
			count: trulyAuthorizedIdsSet.size
		});
		return { authorized: true, allowedDeviceIds: Array.from(trulyAuthorizedIdsSet) };
	}

	const requestedDeviceIds = requestedDeviceIdsStr
		.split(',')
		.map((id) => parseInt(id.trim()))
		.filter((id) => !isNaN(id));

	if (requestedDeviceIds.length === 0) {
		logger.warn(`Auth [${reqId}]: Invalid device_ids format or empty list`, {
			input: requestedDeviceIdsStr
		});
		return { authorized: false, reason: 'Invalid or empty device_ids format' };
	}

	const allowedDeviceIds = requestedDeviceIds.filter((id) => trulyAuthorizedIdsSet!.has(id));
	logger.debug(`Auth [${reqId}]: Filtered allowed device IDs`, { count: allowedDeviceIds.length });

	return { authorized: true, allowedDeviceIds };
}
