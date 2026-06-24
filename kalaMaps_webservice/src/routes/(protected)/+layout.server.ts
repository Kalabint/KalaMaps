import type { RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { fetchAuthorizedDevices, fetchUserMapDefaults } from './layout-helpers';
import { serverNames } from '$lib/server/devices';

export const load = async (event: RequestEvent) => {
	const { fetch, locals } = event;
	const reqId = genReqId();
	const user = locals.user!;

	logger.debug(`LAYOUT LOAD [${reqId}]`, { userId: user.id, path: event.url.pathname });

	const authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
	// serverId -> display name (km_connections.name), for grouping devices by server.
	const servers = await serverNames();

	// Traccar map defaults exist only for OIDC-provisioned accounts with a live token
	const mapDefaults =
		user.oidcSub && locals.traccarToken
			? await fetchUserMapDefaults(fetch, user.oidcSub, locals.traccarToken)
			: { latitude: null, longitude: null, zoom: null };

	return { user, authorizedDevices, serverNames: servers, mapDefaults };
};
