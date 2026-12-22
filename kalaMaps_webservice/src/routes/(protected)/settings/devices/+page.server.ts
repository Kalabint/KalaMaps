import type { RequestEvent } from '@sveltejs/kit';
import { listDeletedMarkers, listDevicePolicies, serverNames } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import type { QrParams } from '$lib/shared/phoneQr';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	return {
		isAdmin: user.isAdmin,
		devices: await listDevicePolicies(user.isAdmin ? null : user.id),
		// The deleted-device markers under the table, admin only: what keeps a deleted
		// device out of the sync, and what Undo lifts.
		deleted: user.isAdmin ? await listDeletedMarkers() : [],
		serverNames: await serverNames(),
		// What the setup QR of a phone's card carries (the card opens for admins only).
		qrParams: (await getEffectiveSetting('osmand.qr_params')) as QrParams,
		// The length of "Last N days", for the History choice's label.
		windowDays: Math.floor(Number(await getEffectiveSetting('loader.coverage_window_days'))) || 180,
		optInAllowed: {
			h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true
		}
	};
};
