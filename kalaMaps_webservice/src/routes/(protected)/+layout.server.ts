import type { RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { fetchAuthorizedDevices } from './layout-helpers';
import { serverNames } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';

export const load = async (event: RequestEvent) => {
	const { fetch, locals } = event;
	const reqId = genReqId();
	const user = locals.user!;

	logger.debug(`LAYOUT LOAD [${reqId}]`, { userId: user.id, path: event.url.pathname });

	const authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
	// serverId -> display name (km_connections.name), for grouping devices by server.
	const servers = await serverNames();

	// Map defaults are km-owned settings (registry default = the seed; admins
	// override via System settings). URL params / stored view state win over them.
	const mapDefaults = {
		latitude: (await getEffectiveSetting('webservice.map_center_lat')) as number,
		longitude: (await getEffectiveSetting('webservice.map_center_lon')) as number,
		zoom: (await getEffectiveSetting('webservice.map_zoom')) as number
	};

	return { user, authorizedDevices, serverNames: servers, mapDefaults };
};
