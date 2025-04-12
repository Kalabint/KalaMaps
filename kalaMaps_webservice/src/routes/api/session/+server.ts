import { json, type RequestEvent } from '@sveltejs/kit';
import { verifySession } from '$lib/server/auth'; // Uses event.fetch now
import { traccarConfig } from '$lib/config';
import { logger } from '$lib/logger';

// Type for the expected device response from Traccar /api/devices
// Add more properties if needed by the client
interface TraccarDevice {
    id: number;
    name?: string;
    uniqueId?: string;
}

/**
 * GET /auth/session
 * Checks the current session cookie against Traccar.
 * If valid, returns user session data (from Traccar /api/session)
 * and authorized device IDs (from Traccar /api/devices).
 * If invalid or no session, returns { valid: false }.
 */
export const GET = async (event: RequestEvent) => {
    const { cookies, fetch } = event; // Use event.fetch from the handler arg

    const sessionId = cookies.get(traccarConfig.sessionCookie) || null;

    if (!sessionId) {
        logger.debug('[API /auth/session] No session cookie found.');
        return json({ valid: false });
    }

    // 1. Verify session against Traccar /api/session
    // verifySession now requires fetch to be passed
    const sessionResult = await verifySession(sessionId, fetch);

    if (!sessionResult.success) {
        logger.debug('[API /auth/session] Session verification failed.', { reason: sessionResult.message });
        // Optionally clear the invalid cookie from the browser
        // cookies.delete(traccarConfig.sessionCookie, { path: '/' });
        return json({ valid: false });
    }

    // Session is valid, user data is in sessionResult.data
    const userData = sessionResult.data;

    // 2. Fetch authorized device IDs from Traccar /api/devices
    let authorizedDeviceIds: number[] = [];
    try {
        const devicesUrl = `${traccarConfig.apiUrl}/devices`; // Traccar endpoint for devices
        logger.debug('[API /auth/session] Fetching devices from Traccar', { url: devicesUrl });

        const devicesResponse = await fetch(devicesUrl, { // Use event.fetch again
            method: 'GET',
            headers: {
                // Pass the same session cookie to the /devices endpoint
                'Cookie': `${traccarConfig.sessionCookie}=${sessionId}`
            }
        });

        if (devicesResponse.ok) {
            const devicesData: TraccarDevice[] = await devicesResponse.json();
            // Extract only the IDs, or return full device objects if needed by client
            authorizedDeviceIds = devicesData.map(device => device.id);
            logger.debug('[API /auth/session] Successfully fetched devices.', { count: authorizedDeviceIds.length });
        } else {
            logger.warn('[API /auth/session] Failed to fetch devices from Traccar.', {
                status: devicesResponse.status,
                statusText: devicesResponse.statusText
            });
            // Proceed without device IDs if fetching fails
        }
    } catch (error: any) {
        logger.error('[API /auth/session] Error fetching devices from Traccar.', { message: error.message });
        // Proceed without device IDs on error
    }

    // 3. Return combined data
    logger.debug('[API /auth/session] Returning valid session data.', { userId: userData?.id });
    return json({
        valid: true,
        user: userData,
        devices: authorizedDeviceIds // Include device IDs
    });
};
