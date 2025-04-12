import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
// import { TRACCAR_API_URL } from '$env/static/private'; // Use private env variables
import { traccarConfig } from '$lib/config'; // Import config object
import { extractJSessionId } from '$lib/server/auth'; // Helper to clean cookie

// Define the expected structure of a device object from Traccar API
interface TraccarDevice {
    id: number;
    // Add other fields if needed, but we only care about id for now
    name?: string;
    uniqueId?: string;
    // ... other properties
}

export async function GET(event: RequestEvent) {
    const { cookies, fetch: svelteFetch } = event;
    const reqId = Math.random().toString(36).substring(2, 8);
    logger.debug(`API /api/devices START [${reqId}]`);

    // 1. Get Session Cookie
    const rawSessionCookie = cookies.get(traccarConfig.sessionCookie); // Use cookie name from config
    if (!rawSessionCookie) {
        logger.warn(`API /api/devices [${reqId}]: No ${traccarConfig.sessionCookie} cookie found.`);
        throw error(401, 'Unauthorized: Missing session cookie');
    }

    // Optional: Clean the session ID
    const sessionId = extractJSessionId(rawSessionCookie);
    if (!sessionId) {
        logger.warn(`API /api/devices [${reqId}]: Invalid ${traccarConfig.sessionCookie} format.`);
        throw error(401, 'Unauthorized: Invalid session format');
    }
    const cookieHeader = `${traccarConfig.sessionCookie}=${sessionId}`;
    logger.debug(`API /api/devices [${reqId}]: Using cookie`, { cookieHeader });

    // 2. Fetch devices from external Traccar API using config
    const targetUrl = `${traccarConfig.apiUrl}/devices`;
    logger.debug(`API /api/devices [${reqId}]: Fetching from external Traccar`, { url: targetUrl });

    let traccarResponse;
    try {
        traccarResponse = await svelteFetch(targetUrl, {
            method: 'GET',
            headers: {
                'Cookie': cookieHeader,
                'Accept': 'application/json'
            }
        });
    } catch (fetchError: any) {
        logger.error(`API /api/devices [${reqId}]: Fetch error connecting to Traccar`, { 
            message: fetchError.message,
            cause: fetchError.cause, 
            url: targetUrl 
        });
        throw error(502, 'Bad Gateway: Could not connect to Traccar API');
    }

    logger.debug(`API /api/devices [${reqId}]: Received response from Traccar`, { status: traccarResponse.status, statusText: traccarResponse.statusText });

    // 3. Check Traccar Response Status
    if (!traccarResponse.ok) {
        // Attempt to read body for more info, but don't fail if it's empty/not json
        let errorBody = await traccarResponse.text().catch(() => 'Could not read error body');
        logger.warn(`API /api/devices [${reqId}]: Traccar API returned non-OK status`, { 
            status: traccarResponse.status, 
            statusText: traccarResponse.statusText, 
            body: errorBody.substring(0, 200) // Log snippet of body 
        });
        // Forward the status code if possible, otherwise use 502
        const statusCode = (traccarResponse.status >= 400 && traccarResponse.status < 600) ? traccarResponse.status : 502;
        throw error(statusCode, `Traccar API Error: ${traccarResponse.statusText}`);
    }

    // 4. Parse JSON Response
    let devicesData: TraccarDevice[];
    try {
        devicesData = await traccarResponse.json();
    } catch (parseError: any) {
        logger.error(`API /api/devices [${reqId}]: Failed to parse JSON response from Traccar`, { message: parseError.message });
        throw error(500, 'Internal Server Error: Invalid response from Traccar API');
    }

    // 5. Extract Device IDs
    if (!Array.isArray(devicesData)) {
        logger.error(`API /api/devices [${reqId}]: Traccar response was not an array`, { responseType: typeof devicesData });
        throw error(500, 'Internal Server Error: Unexpected response format from Traccar API');
    }

    const deviceIds = devicesData
        .map(device => device?.id) // Get the id field
        .filter(id => typeof id === 'number' && !isNaN(id)); // Filter out any null/undefined/non-numeric ids

    logger.debug(`API /api/devices [${reqId}]: Successfully fetched and parsed device IDs`, { count: deviceIds.length });

    // 6. Return IDs as JSON
    return json(deviceIds);
} 