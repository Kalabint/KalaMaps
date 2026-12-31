import type { PageServerLoad } from './$types';
import { listUsers } from '$lib/server/users';
import { requireAdmin } from '$lib/server/security/permissions';
import { listConnections } from '$lib/server/connections';
import { DEVICE_POLL_S, userSyncFailure } from '$lib/server/devicePoller';
import { getEffectiveSetting } from '$lib/server/settings';
import { accountSources } from './accountSource.server';

/** What the automatic user sync does, or why it did not; null where no Traccar is asked. */
async function userSync() {
	const polled = (await listConnections()).filter(
		(c) => c.enabled && c.apiUrl && c.hasServiceToken
	);
	if (polled.length === 0) return null;
	return {
		minutes: Math.round(DEVICE_POLL_S / 60),
		autoEnable: (await getEffectiveSetting('webservice.oidc_auto_enable')) === true,
		failures: polled.flatMap((c) => {
			const failure = userSyncFailure(c.serverId);
			return failure ? [{ serverId: c.serverId, name: c.name || c.serverId, ...failure }] : [];
		})
	};
}

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	const source = await accountSources();
	return {
		users: (await listUsers()).map((u) => ({ ...u, source: source(u) })),
		userSync: await userSync()
	};
};
