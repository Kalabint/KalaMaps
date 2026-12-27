/**
 * The drive whose picture sheet is open. TripLinks asks, the one
 * DrivePictureSheet in the protected layout shows it, so a card that unmounts
 * or a panel that swipes does not take the sheet with it.
 */
import { writable } from 'svelte/store';
import type { PointRouteStats } from '$lib/stores/pointRoute';

export type PictureDrive = Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>;

export const pictureDrive = writable<PictureDrive | null>(null);

export function openPicture({ serverId, deviceId, from, to }: PictureDrive): void {
	pictureDrive.set({ serverId, deviceId, from, to });
}
