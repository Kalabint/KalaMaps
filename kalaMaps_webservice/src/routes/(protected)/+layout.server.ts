import type { RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { sessionCache } from '$lib/server/sessionCache';
import { fetchAuthorizedDevices, fetchUserMapDefaults } from './layout-helpers';

export const load = async (event: RequestEvent) => {
    const { fetch, locals } = event;
    const reqId = genReqId();
    const user = locals.user!;
    const cacheKey = locals.traccarToken!;

    logger.debug(`LAYOUT LOAD [${reqId}]`, { userId: user.sub, path: event.url.pathname });

    const { needsDeviceRefresh } = sessionCache.get(cacheKey);
    const authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);

    if (needsDeviceRefresh) {
        sessionCache.setDeviceIds(cacheKey, authorizedDevices.map(d => d.id));
    }

    const mapDefaults = await fetchUserMapDefaults(fetch, user.sub, cacheKey);

    return { user, authorizedDevices, mapDefaults };
}
