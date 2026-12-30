import type { RequestEvent } from '@sveltejs/kit';
import { listDevicePolicies, serverNames } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import type { QrParams } from '$lib/shared/phoneQr';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	const devices = await listDevicePolicies(user.isAdmin ? null : user.id);
	return {
		isAdmin: user.isAdmin,
		// What a line of the list shows and a phone's card needs, no storage state.
		devices: devices.map((d) => ({
			serverId: d.serverId,
			id: d.id,
			name: d.name,
			category: d.category,
			uniqueId: d.uniqueId,
			source: d.source,
			lastFixtime: d.lastFixtime,
			dismissable: d.dismissable
		})),
		serverNames: await serverNames(),
		looks: user.prefs.deviceLooks,
		mainDevice: user.prefs.mainDevice,
		// What the setup QR of a phone's card carries (the card opens for admins only).
		qrParams: user.isAdmin
			? ((await getEffectiveSetting('osmand.qr_params')) as QrParams)
			: undefined
	};
};
