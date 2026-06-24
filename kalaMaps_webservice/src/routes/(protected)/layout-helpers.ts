import { logger } from '$lib/logger';
import { traccarConfig } from '$lib/server/config';

export interface MapDefaults {
	latitude: number | null;
	longitude: number | null;
	zoom: number | null;
}

/**
 * Fetches user map preferences (latitude, longitude, zoom) from the Traccar REST API.
 * Only applies to OIDC-provisioned accounts: user.oidcSub is the numeric Traccar
 * user ID (see OidcResource.java) and the traccar_token data-plane cookie holds
 * the Bearer credential.
 */
export async function fetchUserMapDefaults(
	fetch: typeof globalThis.fetch,
	userId: string,
	traccarToken: string
): Promise<MapDefaults> {
	try {
		const response = await fetch(`${traccarConfig.apiUrl}/users/${userId}`, {
			headers: {
				Authorization: `Bearer ${traccarToken}`,
				Accept: 'application/json'
			}
		});
		if (response.ok) {
			const u = await response.json();
			const lat = typeof u.latitude === 'number' ? u.latitude : null;
			const lon = typeof u.longitude === 'number' ? u.longitude : null;
			const zoom = typeof u.zoom === 'number' && u.zoom > 0 ? u.zoom : null;
			// 0,0 means unconfigured in Traccar — return nulls so fallback applies
			if (lat !== 0 || lon !== 0) {
				return { latitude: lat, longitude: lon, zoom };
			}
		} else {
			logger.warn('Failed to fetch Traccar user for map defaults', {
				status: response.status,
				userId
			});
		}
	} catch (err) {
		logger.warn('Error fetching Traccar user for map defaults', {
			message: err instanceof Error ? err.message : String(err)
		});
	}
	return { latitude: null, longitude: null, zoom: null };
}

export interface FrontendDevice {
	// (serverId, id) is the real identity — id alone collides across servers.
	serverId: string;
	id: number;
	name: string;
	disabled: boolean;
}

export async function fetchAuthorizedDevices(
	fetch: typeof globalThis.fetch,
	reqId: string
): Promise<FrontendDevice[]> {
	logger.debug(`LAYOUT LOAD [${reqId}]: Fetching authorized device objects from internal API...`);

	try {
		const response = await fetch('/api/devices');
		logger.debug(`LAYOUT LOAD [${reqId}]: Internal /api/devices response status`, {
			status: response.status
		});

		if (!response.ok) {
			logger.error(`LAYOUT LOAD [${reqId}]: Failed to fetch authorized devices from internal API`, {
				status: response.status,
				statusText: response.statusText
			});
			return [];
		}

		const devicesData = await response.json();

		if (
			!Array.isArray(devicesData) ||
			!devicesData.every(
				(d) =>
					d &&
					typeof d.serverId === 'string' &&
					typeof d.id === 'number' &&
					typeof d.name === 'string' &&
					typeof d.disabled === 'boolean'
			)
		) {
			logger.error(
				`LAYOUT LOAD [${reqId}]: Invalid format received from /api/devices. Expected array of {serverId, id, name, disabled}`,
				{ response: devicesData }
			);
			return [];
		}

		logger.debug(`LAYOUT LOAD [${reqId}]: Successfully fetched devices`, {
			count: devicesData.length
		});

		return devicesData as FrontendDevice[];
	} catch (err) {
		logger.error(`LAYOUT LOAD [${reqId}]: Error calling internal /api/devices`, {
			message: err instanceof Error ? err.message : String(err),
			stack: err instanceof Error ? err.stack : undefined
		});
		return [];
	}
}
