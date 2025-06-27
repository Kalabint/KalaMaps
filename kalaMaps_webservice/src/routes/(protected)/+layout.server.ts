import type { RequestEvent } from '@sveltejs/kit';
import { verifySession, extractJSessionId } from '$lib/server/auth';
import { sessionCache } from '$lib/server/sessionCache';
import { redirect, error, json } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { traccarConfig } from '$lib/config'; // Import config

// Define the structure for frontend device data
interface FrontendDevice {
    id: number;
    name: string;
    disabled: boolean;
    // Add other fields passed from /api/devices if needed later
}

// Helper function to fetch authorized device objects
async function fetchAuthorizedDevices(fetch: typeof globalThis.fetch, reqId: string): Promise<FrontendDevice[]> {
    logger.debug(`LAYOUT LOAD [${reqId}]: Fetching authorized device objects from internal API...`);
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
        const devicesData = await response.json();

        // Validate the received data structure
        if (!Array.isArray(devicesData) || !devicesData.every(d =>
            d && typeof d.id === 'number' && typeof d.name === 'string' && typeof d.disabled === 'boolean'
        )) {
            logger.error(`LAYOUT LOAD [${reqId}]: Invalid format received from /api/devices. Expected array of {id, name, disabled}`, { response: devicesData });
            return [];
        }

        logger.debug(`LAYOUT LOAD [${reqId}]: Successfully fetched devices`, { count: devicesData.length });
        return devicesData as FrontendDevice[]; // Cast to the defined interface
    } catch (err: any) {
        logger.error(`LAYOUT LOAD [${reqId}]: Error calling internal /api/devices`, { message: err.message, stack: err.stack });
        return []; // Return empty on fetch error
    }
}

export const load = async (event: RequestEvent) => {
  const { fetch } = event;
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
  const { data: cachedData, needsUserRefresh, needsDeviceRefresh, lastPath } = sessionCache.get(sessionId);
  logger.debug(`LAYOUT LOAD [${reqId}]: Cache check result`, { 
      hasCache: !!cachedData, 
      needsUserRefresh, 
      needsDeviceRefresh, 
      lastPath 
  });
  
  let userData = cachedData?.user;
  // Still fetch full devices, but cache interaction might use IDs for now
  let authorizedDevices: FrontendDevice[] | undefined;
  let cachedDeviceIds = cachedData?.authorizedDeviceIds; // Use existing cache property name

  if (cachedData) {
    logger.debug(`LAYOUT LOAD [${reqId}]: Cache hit. Checking path change...`, { currentPath });
    const pathChanged = sessionCache.setPath(sessionId, currentPath);
    logger.debug(`LAYOUT LOAD [${reqId}]: Path change check result`, { pathChanged });

    // --- Scenario 1: Path Changed or User Refresh Needed --- 
    if (pathChanged || needsUserRefresh) {
      logger.info(`LAYOUT LOAD [${reqId}]: Path changed or user refresh needed, VERIFYING SESSION...`, { sessionId, pathChanged, needsUserRefresh });
      const result = await verifySession(sessionId, fetch);
      logger.debug(`LAYOUT LOAD [${reqId}]: Verification result`, { success: result.success });
      if (!result.success) {
        logger.warn(`LAYOUT LOAD [${reqId}]: Verification failed, deleting cache & redirecting`);
        sessionCache.delete(sessionId);
        throw redirect(303, '/');
      }
      userData = result.data;
      
      // Now check if device refresh is also needed
      if (needsDeviceRefresh || !cachedDeviceIds) { // Check against cached IDs
         logger.info(`LAYOUT LOAD [${reqId}]: Devices need refresh, fetching...`);
         authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
         // Extract IDs to update the cache
         const deviceIdsToCache = authorizedDevices.map(d => d.id);
         sessionCache.set(sessionId, { user: userData, authorizedDeviceIds: deviceIdsToCache }, currentPath); // Use authorizedDeviceIds for cache
      } else {
         logger.debug(`LAYOUT LOAD [${reqId}]: Devices OK from cache.`);
         // If devices are ok from cache (IDs), we still need the full objects if requested elsewhere?
         // For now, assume if cache is ok, we don't need to return full objects unless fetched.
         // If authorizedDevices wasn't populated by fetch, we need to return something based on cached IDs.
         // This part is tricky without knowing full cache logic. Let's return cached IDs for now if fetch didn't happen.
         // If fetch *did* happen, authorizedDevices will have the data.
         if (!authorizedDevices) {
              // We need to return full device objects for frontend pages like /map.
              // If we only have cached IDs, fetch the full objects now.
              logger.debug(`LAYOUT LOAD [${reqId}]: Cached IDs present but full device objects missing – fetching objects now.`);
              authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
              // Note: we intentionally do NOT update the cache here to avoid unnecessary writes on every navigation.
              //       The cache already holds the IDs, which is sufficient for staleness detection. Full objects can
              //       be refetched cheaply by the server whenever required.
              return { user: userData, authorizedDevices };
         }
         // If fetch happened, update cache with IDs but return full objects
         const deviceIdsToCache = authorizedDevices.map(d => d.id);
         sessionCache.set(sessionId, { user: userData, authorizedDeviceIds: deviceIdsToCache }, currentPath);
      }

      logger.debug(`LAYOUT LOAD [${reqId}]: Returning user data and fetched/processed device data.`);
      // Return full device objects if they were fetched
      return { user: userData, authorizedDevices: authorizedDevices ?? [] }; // Ensure return value is defined
    }

    // --- Scenario 2: Path Unchanged, User OK, Check Devices --- 
    logger.debug(`LAYOUT LOAD [${reqId}]: Path unchanged, user OK. Checking device refresh...`, { needsDeviceRefresh });
    if (needsDeviceRefresh || !cachedDeviceIds) {
        logger.info(`LAYOUT LOAD [${reqId}]: Path unchanged, user OK, but devices need refresh, fetching...`);
        authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
        // Update only the device IDs in the cache
        const deviceIdsToCache = authorizedDevices.map(d => d.id);
        sessionCache.setDeviceIds(sessionId, deviceIdsToCache); // Use original setDeviceIds
        logger.debug(`LAYOUT LOAD [${reqId}]: Device cache updated.`);
        // Return existing user data + new device data (full objects)
        return { user: userData, authorizedDevices };
    }

    // --- Scenario 3: Path Unchanged, User OK, Devices OK --- 
    logger.debug(`LAYOUT LOAD [${reqId}]: Cache fully valid. Using cached data.`);
    // Return user data + IDs from cache (as page expects 'authorizedDevices' prop, but we only have IDs)
    // We SHOULD fetch here if page *needs* full objects, but layout doesn't know that.
    // TEMPORARY: Return IDs under the new prop name until page is updated.
    // OR fetch devices here? Let's fetch to ensure page gets what it expects.
    authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
    return { user: userData, authorizedDevices };

  } else {
     // --- Scenario 4: Cache Miss --- 
     logger.debug(`LAYOUT LOAD [${reqId}]: Cache miss. Verifying session and fetching devices...`);
     const result = await verifySession(sessionId, fetch);
     logger.debug(`LAYOUT LOAD [${reqId}]: Verification result`, { success: result.success });
     if (!result.success) {
         logger.warn(`LAYOUT LOAD [${reqId}]: Verification failed, deleting cache & redirecting`);
         sessionCache.delete(sessionId); // Ensure deleted on fail
         throw redirect(303, '/');
     }
     userData = result.data;
     authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
     const deviceIdsToCache = authorizedDevices.map(d => d.id);
     
     // Update cache with new data (using IDs for devices)
     logger.debug(`LAYOUT LOAD [${reqId}]: Storing fetched data in cache.`);
     sessionCache.set(sessionId, { user: userData, authorizedDeviceIds: deviceIdsToCache }, currentPath);
     return { user: userData, authorizedDevices }; // Return full objects
  }
}; 