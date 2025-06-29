import { get } from 'svelte/store';
import { LiveData, followDevice, deviceData } from '$lib/stores/shared';

let viewportManager: any = null;

export function setViewportManager(manager: any): void {
	viewportManager = manager;
}

export function updateViewStateWithLatestDevicePosition(): void {
	if (!viewportManager) {
		console.warn('[deviceFollower] ViewportManager not initialized');
		return;
	}
	
	viewportManager.updateWithLatestDevicePosition();
}

export function getDeviceNameOrId(id: number | null): string {
	if (id === null) return 'none';
	const $deviceData = get(deviceData);
	return $deviceData?.[id]?.name ?? `ID ${id}`;
}
