/**
 * What one share link's page and track are cut to (docs/design/sharing.md): where
 * the device's track is read from and the link's window.
 */
import { resolveShareRelay, type RelayTarget } from '$lib/shared/relayDb';
import { isLiveWindow } from '$lib/shared/shareRules';
import type { ShareTokenScope } from '$lib/server/security/shareToken';

export interface ShareSource {
	serverId: string;
	/** The upstream of its connection; null = none usable, or the device sends straight here. */
	relay: RelayTarget | null;
}

/**
 * Where the link's track comes from: our tables, by the server it names, with or
 * without a connection. null only for a link that names no server while no sole
 * connection tells which one it means.
 */
export async function shareSource(scope: ShareTokenScope): Promise<ShareSource | null> {
	const relay = await resolveShareRelay(scope.serverId);
	const serverId = relay?.serverId ?? scope.serverId;
	return serverId ? { serverId, relay } : null;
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
