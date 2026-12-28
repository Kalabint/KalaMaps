import { get } from 'svelte/store';
import { followDevice } from '$lib/stores/shared';

// -------------------------------------------------------------
// Screen Wake Lock (keeps the screen on while following a device).
// Side-effect module: importing it wires the followDevice subscription —
// pages do `import '$lib/utils/live/deviceFollower'`.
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
	// One lock at a time: a second one would be left held after the release.
	if (wakeLock) return;
	// Only browsers that implement the API will have navigator.wakeLock
	if ('wakeLock' in navigator) {
		try {
			const lock = await (
				navigator as Navigator & {
					wakeLock: { request(type: 'screen'): Promise<WakeLockSentinel> };
				}
			).wakeLock.request('screen');
			// Unfollowed, or another request answered, while this one was on its way.
			if (wakeLock || get(followDevice) === null) return void lock.release().catch(() => {});
			wakeLock = lock;
			lock.addEventListener('release', () => {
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
