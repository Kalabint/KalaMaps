import type { RequestEvent } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { verifySession, extractJSessionId } from '$lib/server/auth';
import { sessionCache } from '$lib/server/sessionCache';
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
 * Validates that a session cookie exists and extracts the session ID
 * @param event The request event
 * @param reqId Request ID for logging
 * @returns The session ID if valid
 * @throws Redirect to login page if invalid
 */
export function validateSessionCookie(event: RequestEvent, reqId: string): string {
    const rawSessionCookie = event.cookies.get(traccarConfig.sessionCookie) || null;
    if (!rawSessionCookie) {
        logger.warn(`LAYOUT LOAD [${reqId}]: No session cookie (${traccarConfig.sessionCookie}), redirecting`);
        throw redirect(303, '/');
    }

    const sessionId = extractJSessionId(rawSessionCookie);
    if (!sessionId) {
        logger.warn(`LAYOUT LOAD [${reqId}]: Invalid session ID format, redirecting`);
        throw redirect(303, '/');
    }
    logger.debug(`LAYOUT LOAD [${reqId}]: Found session ID`, { sessionId });
    
    return sessionId;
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

/**
 * Verifies the user session with the server
 * @param sessionId Session ID to verify
 * @param fetch Fetch function
 * @param reqId Request ID for logging
 * @returns User data if successful
 * @throws Redirect to login page if unsuccessful
 */
export async function verifyUserSession(event: RequestEvent, sessionId: string, reqId: string): Promise<any> {
    const { cookies, fetch } = event;
    const result = await verifySession(sessionId, fetch);
    logger.debug(`LAYOUT LOAD [${reqId}]: Verification result`, { success: result.success });
    
    if (!result.success) {
        logger.warn(`LAYOUT LOAD [${reqId}]: Verification failed, deleting cache & redirecting`);
        sessionCache.delete(sessionId);
        // Clear the invalid cookie from the browser
        cookies.delete(traccarConfig.sessionCookie, { path: '/' });
        throw redirect(303, '/');
    }
    
    return result.data;
}

/**
 * Updates the session cache with user and device data
 * @param sessionId Session ID
 * @param userData User data
 * @param devices Device data
 * @param currentPath Current path
 * @param reqId Request ID for logging
 */
export function updateSessionCache(
    sessionId: string, 
    userData: any, 
    devices: FrontendDevice[], 
    currentPath: string,
    reqId: string
): void {
    logger.debug(`LAYOUT LOAD [${reqId}]: Storing data in cache.`);
    
    sessionCache.set(
        sessionId,
        { user: userData, authorizedDevices: devices },
        currentPath
    );
}
