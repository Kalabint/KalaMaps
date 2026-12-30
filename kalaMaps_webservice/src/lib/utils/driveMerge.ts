/**
 * Several devices' drive lists as one, newest first. Each device pages back
 * independently, so a row is only shown once no device that still has more to
 * load could hold a newer one: rows older than the oldest loaded row of any
 * unfinished device wait until that device has paged further back.
 */
import type { Drive } from '$lib/components/insights/DriveList.svelte';

export interface MergeFeed {
	key: string;
	/** Loaded drives, newest first. */
	drives: readonly Drive[];
	/** Nothing older is left to load. */
	done: boolean;
}

export type MergedDrive = Drive & { device: string };

export function mergeDrives(feeds: readonly MergeFeed[]): {
	rows: MergedDrive[];
	/** The unfinished device whose next page lifts the cut-off; null once all are finished. */
	next: string | null;
} {
	let cut = -Infinity;
	let next: string | null = null;
	for (const f of feeds) {
		if (f.done) continue;
		// Nothing loaded yet: it may hold anything, so nothing is safe to show.
		const oldest = f.drives.length ? Math.min(...f.drives.map((d) => d.startedAt)) : Infinity;
		if (next === null || oldest > cut) {
			cut = oldest;
			next = f.key;
		}
	}
	const rows = feeds
		.flatMap((f) => f.drives.map((d) => ({ ...d, device: f.key })))
		.filter((d) => d.startedAt >= cut)
		.sort((a, b) => b.startedAt - a.startedAt);
	return { rows, next };
}
