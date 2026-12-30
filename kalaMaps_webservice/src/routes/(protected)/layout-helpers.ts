import { logger } from '$lib/logger';
import type { DeviceFieldKey } from '$lib/shared/deviceFields';

export interface FrontendDevice {
	// (serverId, id) is the real identity — id alone collides across servers.
	serverId: string;
	id: number;
	name: string;
	disabled: boolean;
	/** ISO time of the newest fix; null when the device has none. */
	lastFixtime?: string | null;
	uniqueId?: string;
	/** The user's "Hide this device". */
	hidden?: true;
	category?: string;
	model?: string;
	phone?: string;
	contact?: string;
	note?: string;
	edited?: DeviceFieldKey[];
}

/** null when the list could not be read, which is not the same as no devices. */
export async function fetchAuthorizedDevices(
	fetch: typeof globalThis.fetch,
	reqId: string
): Promise<FrontendDevice[] | null> {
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
			return null;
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
			return null;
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
		return null;
	}
}
