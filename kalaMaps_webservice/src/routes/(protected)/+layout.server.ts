import type { RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { fetchAuthorizedDevices } from './layout-helpers';
import { serverNames } from '$lib/server/devices';

export const load = async (event: RequestEvent) => {
	const { fetch, locals } = event;
	const reqId = genReqId();
	const user = locals.user!;

	logger.debug(`LAYOUT LOAD [${reqId}]`, { userId: user.id, path: event.url.pathname });

	const authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
	// serverId -> display name (km_connections.name), for grouping devices by server.
	const servers = await serverNames();

	// Map defaults are km-owned (no Traccar dependency): the client applies its own
	// defaults when these are null. Per-user Traccar map preferences were dropped with
	// the traccar_token cookie during the WS-relay isolation.
	const mapDefaults = { latitude: null, longitude: null, zoom: null };

	return { user, authorizedDevices, serverNames: servers, mapDefaults };
};
