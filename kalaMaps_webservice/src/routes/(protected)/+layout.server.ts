import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { sessionCache } from '$lib/server/sessionCache';
import {
    validateSessionCookie,
    fetchAuthorizedDevices,
    verifyUserSession,
    updateSessionCache,
    type FrontendDevice
} from './layout-helpers';

/**
 * Server-side load function for protected routes
 * - Validates the session cookie
 * - Checks cache for existing data
 * - Refreshes user and device data as needed
 * - Updates the session cache
 * - Returns data to the layout
 */
export const load = async (event: RequestEvent) => {
    const { fetch } = event;
    const reqId = Math.random().toString(36).substring(2, 8);
    logger.debug(`LAYOUT LOAD START [${reqId}]`, { path: event.url.pathname });
    
    // 1. Validate session cookie and get session ID
    const sessionId = validateSessionCookie(event, reqId);
    const currentPath = event.url.pathname;
    
    // 2. Check cache for existing data
    logger.debug(`LAYOUT LOAD [${reqId}]: Checking cache`, { sessionId });
    const {
        data: cachedData,
        needsUserRefresh,
        needsDeviceRefresh,
        lastPath
    } = sessionCache.get(sessionId);
    
    // 3. Handle cache status
    if (!cachedData) {
        return handleCacheMiss(event, sessionId, currentPath, reqId);
    }
    
    // Update path in cache and check if it changed
    const pathChanged = sessionCache.setPath(sessionId, currentPath);
    
    // 4. Refresh user and device data if needed
    let userData = cachedData.user;
    let authorizedDevices = cachedData.authorizedDevices || [];

    const needsDataRefresh = pathChanged || needsUserRefresh || needsDeviceRefresh;

    if (needsDataRefresh) {
        logger.debug(`LAYOUT LOAD [${reqId}]: Refreshing session data...`, { pathChanged, needsUserRefresh, needsDeviceRefresh });
        // Refresh user data
        userData = await verifyUserSession(event, sessionId, reqId);
        
        // Refresh device data
        authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
        
        // Update cache with the fresh data
        updateSessionCache(sessionId, userData, authorizedDevices, currentPath, reqId);
    }

    // 5. Return data to layout
    logger.debug(`LAYOUT LOAD [${reqId}]: Returning data to layout`, { user: !!userData, deviceCount: authorizedDevices.length });
    return { 
        user: userData, 
        authorizedDevices 
    };
};

/**
 * Handle the case when there's no cached data
 */
async function handleCacheMiss(
    event: RequestEvent,
    sessionId: string,
    currentPath: string,
    reqId: string
) {
    const { fetch } = event;
    logger.debug(`LAYOUT LOAD [${reqId}]: Cache miss. Verifying session and fetching devices...`);
    
    // Verify session
    const userData = await verifyUserSession(event, sessionId, reqId);
    
    // Fetch devices
    const authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
    
    // Update cache
    updateSessionCache(sessionId, userData, authorizedDevices, currentPath, reqId);
    
    // Return data
    return { 
        user: userData, 
        authorizedDevices 
    };
}
