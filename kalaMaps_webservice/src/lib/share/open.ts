/**
 * The share sheet and the caller's own links. The device card, TripLinks and the
 * Review page ask, the one ShareSheet in the protected layout shows it, so a card
 * that unmounts or a panel that swipes does not take the sheet with it.
 */
import { writable } from 'svelte/store';
import type { OwnShare } from '$lib/shared/shareRequest';
import type { ReviewData } from '$lib/shared/review';
import type { Way } from '$lib/picture/reviewTrack';

export interface PictureDrive {
	serverId: string;
	deviceId: number;
	from: number;
	to: number;
}

export interface PictureReview {
	review: ReviewData;
	serverId: string;
	deviceId: number;
	/** The whole track of the period. */
	ways: Way[];
	/** Per way the epoch second of its first fix. */
	starts: number[];
	/** The page shows the far trips too. */
	all: boolean;
}

/** A drive, or a review (picture and video); with neither, the live position (link only). */
export interface ShareTarget {
	serverId: string;
	deviceId: number;
	name?: string;
	/** A drive's window. */
	drive?: { from: number; to: number };
	/** A link that exists: the sheet opens on it, to hand it on or to change it. */
	share?: Pick<OwnShare, 'id' | 'live' | 'expiresAt'> & {
		/** null = not kept in plain text: nothing to hand on. */
		url: string | null;
	};
	/** Opened to change the link: what it shows comes first. */
	edit?: boolean;
	period?: PictureReview;
	/** What of a review was asked for; a drive opens on the tab it was left on. */
	as?: 'picture' | 'video';
}

export const shareTarget = writable<ShareTarget | null>(null);

export const openShare = (target: ShareTarget) => shareTarget.set(target);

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
