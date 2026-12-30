import type { LayoutServerLoad } from './$types';
import { logger, genReqId } from '$lib/logger';
import { fetchAuthorizedDevices } from './layout-helpers';
import { shownDevices } from '$lib/utils/deviceLooks';
import { serverNames } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { DEFAULT_SPEED_MARKS, parseSpeedMarks } from '$lib/shared/speedMarks';
import { driveRules } from '$lib/shared/trips';

export const load: LayoutServerLoad = async (event) => {
	const { fetch, locals, depends } = event;
	// Re-run when the device list has changed (live/deviceList.ts).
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

	return {
		user,
		// What the pages list and draw, and every device of the user's for what needs them
		// all: the colours' order, the device's own page, access.
		authorizedDevices: shownDevices(authorizedDevices ?? [], event.url.searchParams.get('device')),
		everyDevice: authorizedDevices ?? [],
		devicesRead: authorizedDevices !== null,
		serverNames: servers,
		mapDefaults,
		speedMarks,
		driveRules: driveRules()
	};
};
