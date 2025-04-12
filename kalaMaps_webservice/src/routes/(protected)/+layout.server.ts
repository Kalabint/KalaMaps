import type { RequestEvent } from '@sveltejs/kit';
import { verifySession, extractJSessionId } from '$lib/server/auth';
import { sessionCache } from '$lib/server/sessionCache';
import { redirect, error, json } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { traccarConfig } from '$lib/config'; // Import config

// Helper function to fetch authorized device IDs
async function fetchAuthorizedDeviceIds(fetch: typeof globalThis.fetch, reqId: string): Promise<number[]> {
    logger.debug(`LAYOUT LOAD [${reqId}]: Fetching authorized device IDs from internal API...`);
    try {
        const response = await fetch('/api/devices'); // Use relative path and provided fetch
        logger.debug(`LAYOUT LOAD [${reqId}]: Internal /api/devices response status`, { status: response.status });

        if (!response.ok) {
            // Log the error but return empty array to allow page to load
            logger.error(`LAYOUT LOAD [${reqId}]: Failed to fetch authorized devices from internal API`, { 
                status: response.status, 
                statusText: response.statusText 
            });
            return [];
        }
        const deviceIds = await response.json();
        if (!Array.isArray(deviceIds) || !deviceIds.every(id => typeof id === 'number')) {
            logger.error(`LAYOUT LOAD [${reqId}]: Invalid format received from /api/devices`, { response: deviceIds });
            return [];
        }
        logger.debug(`LAYOUT LOAD [${reqId}]: Successfully fetched devices`, { count: deviceIds.length });
        return deviceIds;
    } catch (err: any) {
        logger.error(`LAYOUT LOAD [${reqId}]: Error calling internal /api/devices`, { message: err.message, stack: err.stack });
        return []; // Return empty on fetch error
    }
}

export const load = async (event: RequestEvent) => {
  const { fetch } = event; // Destructure fetch for use
  const reqId = Math.random().toString(36).substring(2, 8);
  logger.debug(`LAYOUT LOAD START [${reqId}]`, { path: event.url.pathname });
  
  // Always verify session for protected routes
  const rawSessionCookie = event.cookies.get(traccarConfig.sessionCookie) || null; // Use config value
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

  const currentPath = event.url.pathname;
  
  // Check cache first
  logger.debug(`LAYOUT LOAD [${reqId}]: Checking cache`, { sessionId });
  // Get cache data, including refresh flags
  const { data: cachedData, needsUserRefresh, needsDeviceRefresh, lastPath } = sessionCache.get(sessionId);
  logger.debug(`LAYOUT LOAD [${reqId}]: Cache check result`, { 
      hasCache: !!cachedData, 
      needsUserRefresh, 
      needsDeviceRefresh, 
      lastPath 
  });
  
  let userData = cachedData?.user;
  let authorizedDeviceIds = cachedData?.authorizedDeviceIds;

  if (cachedData) {
    logger.debug(`LAYOUT LOAD [${reqId}]: Cache hit. Checking path change...`, { currentPath });
    const pathChanged = sessionCache.setPath(sessionId, currentPath);
    logger.debug(`LAYOUT LOAD [${reqId}]: Path change check result`, { pathChanged });

    // --- Scenario 1: Path Changed or User Refresh Needed --- 
    // Always verify session if path changed or user data is stale
    if (pathChanged || needsUserRefresh) {
      logger.info(`LAYOUT LOAD [${reqId}]: Path changed or user refresh needed, VERIFYING SESSION...`, { sessionId, pathChanged, needsUserRefresh });
      const result = await verifySession(sessionId, fetch); // Pass fetch again
      logger.debug(`LAYOUT LOAD [${reqId}]: Verification result`, { success: result.success });
      if (!result.success) {
        logger.warn(`LAYOUT LOAD [${reqId}]: Verification failed, deleting cache & redirecting`);
        sessionCache.delete(sessionId);
        throw redirect(303, '/');
      }
      userData = result.data; // Update user data
      
      // Now check if device refresh is also needed
      if (needsDeviceRefresh || !authorizedDeviceIds) {
         logger.info(`LAYOUT LOAD [${reqId}]: Devices need refresh, fetching...`);
         authorizedDeviceIds = await fetchAuthorizedDeviceIds(fetch, reqId);
      } else {
         logger.debug(`LAYOUT LOAD [${reqId}]: Devices OK from cache.`);
      }

      // Update cache with potentially new user data and device IDs
      logger.debug(`LAYOUT LOAD [${reqId}]: Updating cache after verification/refresh.`);
      sessionCache.set(sessionId, { user: userData, authorizedDeviceIds }, currentPath);
      return { user: userData, authorizedDeviceIds };
    }

    // --- Scenario 2: Path Unchanged, User OK, Check Devices --- 
    logger.debug(`LAYOUT LOAD [${reqId}]: Path unchanged, user OK. Checking device refresh...`, { needsDeviceRefresh });
    if (needsDeviceRefresh || !authorizedDeviceIds) { // Also fetch if devices missing from cache somehow
        logger.info(`LAYOUT LOAD [${reqId}]: Path unchanged, user OK, but devices need refresh, fetching...`);
        authorizedDeviceIds = await fetchAuthorizedDeviceIds(fetch, reqId);
        // Update only the device IDs in the cache
        sessionCache.setDeviceIds(sessionId, authorizedDeviceIds);
        logger.debug(`LAYOUT LOAD [${reqId}]: Device cache updated.`);
        // Return existing user data + new device data
        return { user: userData, authorizedDeviceIds }; 
    }

    // --- Scenario 3: Path Unchanged, User OK, Devices OK --- 
    logger.debug(`LAYOUT LOAD [${reqId}]: Cache fully valid. Using cached data.`);
    return { user: userData, authorizedDeviceIds };

  } else {
     // --- Scenario 4: Cache Miss --- 
     logger.debug(`LAYOUT LOAD [${reqId}]: Cache miss. Verifying session and fetching devices...`);
     const result = await verifySession(sessionId, fetch); // Pass fetch again
     logger.debug(`LAYOUT LOAD [${reqId}]: Verification result`, { success: result.success });
     if (!result.success) {
         logger.warn(`LAYOUT LOAD [${reqId}]: Verification failed, deleting cache & redirecting`);
         sessionCache.delete(sessionId); // Ensure deleted on fail
         throw redirect(303, '/');
     }
     userData = result.data;
     authorizedDeviceIds = await fetchAuthorizedDeviceIds(fetch, reqId);
     
     // Update cache with new data
     logger.debug(`LAYOUT LOAD [${reqId}]: Storing fetched data in cache.`);
     sessionCache.set(sessionId, { user: userData, authorizedDeviceIds }, currentPath);
     return { user: userData, authorizedDeviceIds };
  }
}; 