import { describe, it, expect, beforeEach, vi } from 'vitest';
import { followDevice } from '$lib/stores/shared';

/** The screen locks asked for and not yet released. */
const held = new Set<object>();

function sentinel() {
	const lock = {
		release: () => {
			held.delete(lock);
			return Promise.resolve();
		},
		addEventListener: () => {}
	};
	held.add(lock);
	return Promise.resolve(lock);
}

describe('deviceFollower wake lock', () => {
	beforeEach(async () => {
		vi.stubGlobal('navigator', { wakeLock: { request: sentinel } });
		await import('$lib/utils/live/deviceFollower');
		followDevice.set(null);
		await vi.waitFor(() => expect(held.size).toBe(0));
	});

	it('holds one lock over a change of device and none after the follow ends', async () => {
		followDevice.set('a:1');
		await vi.waitFor(() => expect(held.size).toBe(1));
		followDevice.set('a:2');
		await Promise.resolve();
		expect(held.size).toBe(1);
		followDevice.set(null);
		expect(held.size).toBe(0);
	});

	it('leaves no lock when the follow ends before the lock is given', async () => {
		followDevice.set('a:1');
		followDevice.set(null);
		await new Promise((r) => setTimeout(r));
		expect(held.size).toBe(0);
	});

	it('leaves one lock when the device changes before the first is given', async () => {
		followDevice.set('a:1');
		followDevice.set('a:2');
		await new Promise((r) => setTimeout(r));
		expect(held.size).toBe(1);
		followDevice.set(null);
		expect(held.size).toBe(0);
	});
});
