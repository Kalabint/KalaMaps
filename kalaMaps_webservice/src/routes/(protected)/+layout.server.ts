import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { sessionCache } from '$lib/server/sessionCache';
import { fetchAuthorizedDevices, fetchUserMapDefaults, type FrontendDevice } from './layout-helpers';

/**
 * Simplified protected layout - auth handled in hooks.server.ts
 * Just fetches and caches device data for the authenticated user
 */
export const load = async (event: RequestEvent) => {
    const { fetch, locals } = event;
    const reqId = Math.random().toString(36).substring(2, 8);
    
    // User is already authenticated by hooks.server.ts
    const user = locals.user!;
    const cacheKey = locals.traccarToken!;
    const currentPath = event.url.pathname;
    
    logger.debug(`LAYOUT LOAD START [${reqId}]`, { 
        userId: user.sub,
        path: currentPath 
    });
    
    // Check cache for device data
    const { data: cachedData, needsDeviceRefresh } = sessionCache.get(cacheKey);
    
    let authorizedDevices: FrontendDevice[] = [];
    
    if (cachedData?.authorizedDeviceIds && !needsDeviceRefresh) {
        logger.debug(`LAYOUT LOAD [${reqId}]: Cache hit, fetching full device data`);
        // Cache only stores IDs, need to fetch full device data
        authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
    } else {
        logger.debug(`LAYOUT LOAD [${reqId}]: Fetching devices from Traccar`);
        authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
        
        // Update cache with device IDs
        const deviceIds = authorizedDevices.map(d => d.id);
        sessionCache.setDeviceIds(cacheKey, deviceIds);
    }
    
    const mapDefaults = await fetchUserMapDefaults(fetch, user.sub, locals.traccarToken!);

    return {
        user,
        authorizedDevices,
        mapDefaults
    };
}
