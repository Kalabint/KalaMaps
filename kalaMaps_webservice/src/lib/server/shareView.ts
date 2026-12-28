/**
 * What one share link's page and track are cut to (docs/design/sharing.md): where
 * the device's track is read from and the link's window.
 */
import { isPushDevice, resolveShareRelay, type RelayTarget } from '$lib/shared/relayDb';
import { isLiveWindow } from '$lib/shared/shareRules';
import type { ShareTokenScope } from '$lib/server/security/shareToken';

export interface ShareSource {
	serverId: string;
	/** The upstream of its connection; null = the device sends straight here. */
	relay: RelayTarget | null;
}

/** null when the link's device cannot be served: its connection is disabled or gone. */
export async function shareSource(scope: ShareTokenScope): Promise<ShareSource | null> {
	const relay = await resolveShareRelay(scope.serverId);
	if (relay) return { serverId: relay.serverId, relay };
	const { serverId, deviceId } = scope;
	return serverId && (await isPushDevice(serverId, deviceId)) ? { serverId, relay: null } : null;
}

export interface ShareWindow {
	live: boolean;
	from: Date;
	/** The end of what exists to be shown: a live window's is the present. */
	to: Date;
}

export function shareWindow(scope: ShareTokenScope): ShareWindow {
	const now = Date.now();
	const live = isLiveWindow(scope.viewTo, now);
	return { live, from: scope.viewFrom, to: live ? new Date(now) : scope.viewTo! };
}
