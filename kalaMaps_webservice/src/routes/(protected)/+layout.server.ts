import type { LayoutServerLoad } from './$types';
import { logger, genReqId } from '$lib/logger';
import { fetchAuthorizedDevices } from './layout-helpers';
import { serverNames } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { commentsEnabled } from '$lib/server/commentsAccess';
import { env } from '$env/dynamic/private';
import { DEFAULT_SPEED_MARKS, parseSpeedMarks } from '$lib/shared/speedMarks';
import { driveRules } from '$lib/shared/trips';

export const load: LayoutServerLoad = async (event) => {
	const { fetch, locals, depends } = event;
	// The map re-runs this load when a live position names a device it does not list.
	depends('app:devices');
	const reqId = genReqId();
	const user = locals.user!;

	logger.debug(`LAYOUT LOAD [${reqId}]`, { userId: user.id, path: event.url.pathname });

	const authorizedDevices = await fetchAuthorizedDevices(fetch, reqId);
	// serverId -> display name (km_connections.name), for grouping devices by server.
	const servers = await serverNames();

	// Map defaults: the user's home view (synced from Traccar, see prefsFromTraccarUser),
	// else the km-owned settings (registry default = the seed; admins override via
	// System settings). URL params / stored view state win over both.
	const home = user.prefs.mapDefault;
	const zoom = (await getEffectiveSetting('webservice.map_zoom')) as number;
	const mapDefaults = home
		? { latitude: home.latitude, longitude: home.longitude, zoom: home.zoom ?? zoom }
		: {
				latitude: (await getEffectiveSetting('webservice.map_center_lat')) as number,
				longitude: (await getEffectiveSetting('webservice.map_center_lon')) as number,
				zoom
			};

	// The speed charts' marks: the user's own list, else the server's.
	const speedMarks =
		user.prefs.speedMarks ??
		parseSpeedMarks(await getEffectiveSetting('webservice.speed_marks_kmh')) ??
		DEFAULT_SPEED_MARKS;

	// Comments (lib/comments): the version the page was loaded with goes with each one.
	const comments =
		user.isAdmin && (await commentsEnabled()) ? { version: env.KALAMAPS_VERSION || 'dev' } : null;

	return {
		user,
		authorizedDevices,
		serverNames: servers,
		mapDefaults,
		speedMarks,
		comments,
		driveRules: driveRules()
	};
};
