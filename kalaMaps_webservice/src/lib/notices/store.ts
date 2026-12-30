import { derived, writable, type Readable } from 'svelte/store';

/**
 * App-wide notice bus. Producers raise/clear by stable id; the Banner renders
 * only the single worst active notice. This module is the whole seam — the
 * rest of the app never imports the Banner, and the Banner imports nothing
 * but this store.
 */

/** `hint`: no alarm, what would help. `loading`: what the map is loading. */
export type NoticeSeverity = 'blocking' | 'degraded' | 'local' | 'hint' | 'loading';

export interface AppNotice {
	/** Stable key — raising the same id replaces it, clearNotice(id) removes it. */
	id: string;
	severity: NoticeSeverity;
	message: string;
	/** Optional call-to-action rendered as a link-button. */
	action?: { label: string; href: string };
}

/** Lower rank = worse: the one that gets the pill. */
const RANK: Record<NoticeSeverity, number> = {
	blocking: 0,
	degraded: 1,
	local: 2,
	hint: 3,
	loading: 4
};

const notices = writable<Record<string, AppNotice>>({});

export function raiseNotice(notice: AppNotice): void {
	notices.update((all) => ({ ...all, [notice.id]: notice }));
}

export function clearNotice(id: string): void {
	notices.update((all) => {
		if (!(id in all)) return all;
		const rest = { ...all };
		delete rest[id];
		return rest;
	});
}

/** The one notice the Banner shows: worst severity wins. */
export const activeNotice: Readable<AppNotice | null> = derived(notices, (all) => {
	let worst: AppNotice | null = null;
	for (const n of Object.values(all)) {
		if (!worst || RANK[n.severity] < RANK[worst.severity]) worst = n;
	}
	return worst;
});
