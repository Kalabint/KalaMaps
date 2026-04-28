import { logger } from '$lib/logger';
import { traccarConfig } from '$lib/config';

export interface MapDefaults {
    latitude: number | null;
    longitude: number | null;
    zoom: number | null;
}

/**
 * Fetches user map preferences (latitude, longitude, zoom) from the Traccar REST API.
 * The OIDC userinfo endpoint only returns sub/name/email — map prefs live in /api/users/{id}.
 * user.sub is the numeric Traccar user ID (see OidcResource.java).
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
            logger.warn('Failed to fetch Traccar user for map defaults', { status: response.status, userId });
        }
    } catch (err: any) {
        logger.warn('Error fetching Traccar user for map defaults', { message: err.message });
    }
    return { latitude: null, longitude: null, zoom: null };
}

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

