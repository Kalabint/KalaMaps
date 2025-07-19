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
        return handleCacheMiss(sessionId, fetch, currentPath, reqId);
    }
    
    // Update path in cache and check if it changed
    const pathChanged = sessionCache.setPath(sessionId, currentPath);
    
    // 4. Refresh user data if needed
    let userData = cachedData.user;
    if (pathChanged || needsUserRefresh) {
        userData = await verifyUserSession(sessionId, fetch, reqId);
    }
    
    // 5. Refresh device data if needed
    let authorizedDevices: FrontendDevice[] = [];
    
    if (pathChanged || needsUserRefresh || needsDeviceRefresh || !cachedData.authorizedDeviceIds) {
        // Devices need refresh
        authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
        
        // Update cache with fresh data
        updateSessionCache(sessionId, userData, authorizedDevices, currentPath, reqId);
    } else {
        // Devices don't need refresh, but we still need to fetch them to return full objects
        // This is because we only cache IDs but need to return full objects
        authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
    }
    
    // 6. Return data to layout
    return { 
        user: userData, 
        authorizedDevices 
    };
};

/**
 * Handle the case when there's no cached data
 */
async function handleCacheMiss(
    sessionId: string,
    fetch: typeof globalThis.fetch,
    currentPath: string,
    reqId: string
) {
    logger.debug(`LAYOUT LOAD [${reqId}]: Cache miss. Verifying session and fetching devices...`);
    
    // Verify session
    const userData = await verifyUserSession(sessionId, fetch, reqId);
    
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
