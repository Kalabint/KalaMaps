/**
 * What one share link's page and track are cut to (docs/design/sharing.md): where
 * the device's track is read from and the window that is visible.
 */
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { isPushDevice, resolveShareRelay, type RelayTarget } from '$lib/shared/relayDb';
import { isLiveWindow, visibleWindow, type VisibleWindow } from '$lib/shared/shareRules';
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

export interface ShareWindow extends VisibleWindow {
	live: boolean;
	/** The end of what exists to be shown: a live window's is the present. */
	to: Date;
}

/**
 * Finding a hidden end reads fixes, and a viewer's page asks every few seconds.
 * Late fixes can move it, so nothing is kept for long; a car still on its way out
 * is looked at again sooner.
 */
const FOUND_TTL_MS = 30_000;
const PENDING_TTL_MS = 5_000;
const CACHE_MAX = 500;
const cache = new Map<string, { until: number; value: Promise<VisibleWindow> }>();

export async function shareWindow(scope: ShareTokenScope, serverId: string): Promise<ShareWindow> {
	const now = Date.now();
	const live = isLiveWindow(scope.viewTo, now);
	const end = live ? new Date(now) : scope.viewTo!;
	if (scope.shows.ends) return { live, from: scope.viewFrom, to: end, hidden: [], around: [] };
	const key = `${serverId}:${scope.deviceId}:${scope.viewFrom.getTime()}:${live ? 'live' : end.getTime()}`;
	let entry = cache.get(key);
	if (!entry || entry.until <= now) {
		const value = visibleWindow(kmQuery, serverId, scope.deviceId, scope.viewFrom, end, live);
		entry = { until: now + FOUND_TTL_MS, value };
		if (cache.size >= CACHE_MAX) cache.clear();
		cache.set(key, entry);
		const made = entry;
		value.then(
			(v) => {
				if (!v.from) made.until = now + PENDING_TTL_MS;
			},
			() => cache.delete(key)
		);
	}
	const seen = await entry.value;
	return { ...seen, live, to: seen.to ?? end };
}

/** For tests. */
export function _resetShareWindows(): void {
	cache.clear();
}
