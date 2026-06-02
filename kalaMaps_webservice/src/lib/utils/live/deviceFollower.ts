import { get } from 'svelte/store';
import { followDevice, deviceData } from '$lib/stores/shared';
import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';

let viewportManager: ViewportManager | null = null;

export function setViewportManager(manager: ViewportManager): void {
	viewportManager = manager;
}

export function updateViewStateWithLatestDevicePosition(): void {
	if (!viewportManager) {
		// ViewportManager not initialized
		return;
	}

	viewportManager.updateWithLatestDevicePosition();
}

export function getDeviceNameOrId(id: number | null): string {
	if (id === null) return 'none';
	const $deviceData = get(deviceData);
	return $deviceData?.[id]?.name ?? `ID ${id}`;
}

// -------------------------------------------------------------
// Screen Wake Lock (keeps the screen on while following a device)
// -------------------------------------------------------------
let wakeLock: WakeLockSentinel | null = null;

// Subscribe to followDevice changes and manage Wake Lock automatically
followDevice.subscribe((deviceId) => {
	if (deviceId !== null) {
		// A device is being followed – try to keep the screen awake
		requestWakeLock();
	} else {
		releaseWakeLock();
	}
});

async function handleVisibilityChange() {
	// If the tab becomes visible again, re-acquire the lock if it was lost
	if (document.visibilityState === 'visible' && wakeLock === null) {
		await requestWakeLock();
	}
}

export async function requestWakeLock(): Promise<void> {
	// Only browsers that implement the API will have navigator.wakeLock
	if ('wakeLock' in navigator) {
		try {
			wakeLock = await (
				navigator as Navigator & {
					wakeLock: { request(type: 'screen'): Promise<WakeLockSentinel> };
				}
			).wakeLock.request('screen');
			wakeLock.addEventListener('release', () => {
				// Wake Lock released
				wakeLock = null;
			});
			document.addEventListener('visibilitychange', handleVisibilityChange);
			// Wake Lock acquired
		} catch {
			// Failed to acquire Wake Lock
		}
	} else {
		// Wake Lock API not supported
	}
}

export function releaseWakeLock(): void {
	if (wakeLock) {
		wakeLock.release().catch(() => {
			/* ignore */
		});
		wakeLock = null;
		document.removeEventListener('visibilitychange', handleVisibilityChange);
		// Wake Lock manually released
	}
}
