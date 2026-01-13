import { logger } from '$lib/logger';
import { traccarConfig } from '$lib/config';

// Define the structure for frontend device data
export interface FrontendDevice {
    id: number;
    name: string;
    disabled: boolean;
    // Add other fields passed from /api/devices if needed later
}

/**
 * Fetches authorized devices from the API
 * @param fetch Fetch function
 * @param reqId Request ID for logging
 * @returns Array of authorized devices
 */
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

        // Validate the received data structure
        if (
            !Array.isArray(devicesData) ||
            !devicesData.every(
                (d) =>
                    d &&
                    typeof d.id === 'number' &&
                    typeof d.name === 'string' &&
                    typeof d.disabled === 'boolean'
            )
        ) {
            logger.error(
                `LAYOUT LOAD [${reqId}]: Invalid format received from /api/devices. Expected array of {id, name, disabled}`,
                { response: devicesData }
            );
            return [];
        }

        logger.debug(`LAYOUT LOAD [${reqId}]: Successfully fetched devices`, {
            count: devicesData.length
        });
        
        return devicesData as FrontendDevice[];
    } catch (err: any) {
        logger.error(`LAYOUT LOAD [${reqId}]: Error calling internal /api/devices`, {
            message: err.message,
            stack: err.stack
        });
        return [];
    }
}

