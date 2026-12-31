/**
 * The share sheet and the caller's own links. The device card, TripLinks and the
 * Review page ask, the one ShareSheet in the protected layout shows it, so a card
 * that unmounts or a panel that swipes does not take the sheet with it.
 */
import { writable, type Readable } from 'svelte/store';
import type { OwnShare } from '$lib/shared/shareRequest';
import type { ReviewData, ReviewPeriod } from '$lib/shared/review';
import type { Bounds, Way } from '$lib/picture/reviewTrack';
import type { ReviewTrackSource } from '$lib/picture/reviewLoad';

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
	/** The whole track of the period, coarse: what the frames are taken from. */
	ways: Way[];
	/** Per way the epoch second of its first fix. */
	starts: number[];
	/** The ways as fine as a picture showing `bounds` takes them (reviewLoad.ts). */
	frame: ReviewTrackSource['frame'];
	/** The page shows the far trips too. */
	all: boolean;
	/** The view its map was moved to by hand. */
	view: Bounds | null;
}

/**
 * The period of a review's sheet. The page holds it, so that a pick in the sheet
 * changes the page behind it too.
 */
export interface ReviewPages {
	state: Readable<{
		/** The last review whose figures and ways are both there. */
		subject: PictureReview;
		/** The period asked for, which `subject` is of once `current`. */
		period: ReviewPeriod;
		title: string;
		since: string | null;
		current: boolean;
		failed: boolean;
	} | null>;
	pick: (period: ReviewPeriod) => void;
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
	/** With it, the sheet of a review offers its period. */
	pages?: ReviewPages;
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
