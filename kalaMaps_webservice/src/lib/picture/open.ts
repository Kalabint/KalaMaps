/**
 * The drive or review whose picture sheet is open. TripLinks or the Review page asks, the one
 * DrivePictureSheet in the protected layout shows it, so a card that unmounts
 * or a panel that swipes does not take the sheet with it.
 */
import { writable } from 'svelte/store';
import type { PointRouteStats } from '$lib/stores/pointRoute';
import type { ReviewData } from '$lib/shared/review';
import type { Way } from './reviewTrack';

export type PictureDrive = Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>;

export interface PictureReview {
	review: ReviewData;
	serverId: string;
	deviceId: number;
	/** The whole track of the period, nothing hidden yet. */
	ways: Way[];
	/** The page shows the far trips too. */
	all: boolean;
}

export const pictureDrive = writable<PictureDrive | PictureReview | null>(null);

export const openReviewPicture = (r: PictureReview) => pictureDrive.set(r);

export function openPicture({ serverId, deviceId, from, to }: PictureDrive): void {
	pictureDrive.set({ serverId, deviceId, from, to });
}
