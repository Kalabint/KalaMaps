/**
 * The share sheet and the caller's own links. The device card and TripLinks ask,
 * the one ShareSheet in the protected layout shows it.
 */
import { writable } from 'svelte/store';
import type { OwnShare } from '$lib/shared/shareRequest';

export interface ShareTarget {
	serverId: string;
	deviceId: number;
	name?: string;
	/** A drive's window; absent = the live position. */
	drive?: { from: number; to: number };
	/** A link that exists: the sheet opens on it, to hand it to someone else. */
	share?: OwnShare;
}

export const shareTarget = writable<ShareTarget | null>(null);

export function openShare({ serverId, deviceId, name, drive, share }: ShareTarget): void {
	shareTarget.set({ serverId, deviceId, name, drive, share });
}

export const ownShares = writable<OwnShare[]>([]);

/** The caller's links; on a failure the list held stays. */
export async function loadOwnShares(): Promise<void> {
	try {
		const res = await fetch('/api/shares', { cache: 'no-store' });
		const body = res.ok ? ((await res.json()) as { shares?: OwnShare[] }) : null;
		if (Array.isArray(body?.shares)) ownShares.set(body.shares);
	} catch {
		// Offline: the list is read again the next time it is shown.
	}
}

export async function endShare(id: string): Promise<boolean> {
	const res = await fetch(`/api/shares/${id}`, { method: 'DELETE' }).catch(() => null);
	await loadOwnShares();
	return !!res?.ok;
}
