import { describe, it, expect } from 'vitest';
import { createUnknownDeviceWatch } from '$lib/utils/live/unknownDevices';

const known = new Set(['s:1', 's:2']);

describe('createUnknownDeviceWatch', () => {
	it('does nothing for known keys', () => {
		const w = createUnknownDeviceWatch(5000);
		expect(w.check(known, ['s:1', 's:2'], 0)).toEqual({ refresh: false, waitMs: null });
	});

	it('refreshes once for an unknown key, never again for the same key', () => {
		const w = createUnknownDeviceWatch(5000);
		expect(w.check(known, ['s:1', 's:9'], 0).refresh).toBe(true);
		// Still unknown after its refresh (not authorised): no re-fetch per frame.
		expect(w.check(known, ['s:9'], 6000)).toEqual({ refresh: false, waitMs: null });
		expect(w.check(known, ['s:9'], 60000)).toEqual({ refresh: false, waitMs: null });
	});

	it('one refresh for many unknown keys in one frame', () => {
		const w = createUnknownDeviceWatch(5000);
		expect(w.check(known, ['s:7', 's:8', 's:9'], 0).refresh).toBe(true);
		expect(w.check(known, ['s:7', 's:8', 's:9'], 10000).refresh).toBe(false);
	});

	it('serves a key inside the throttle window with one trailing refresh', () => {
		const w = createUnknownDeviceWatch(5000);
		expect(w.check(known, ['s:8'], 1000).refresh).toBe(true);
		expect(w.check(known, ['s:9'], 2000)).toEqual({ refresh: false, waitMs: 4000 });
		expect(w.check(known, ['s:9'], 3000)).toEqual({ refresh: false, waitMs: 3000 });
		expect(w.check(known, ['s:9'], 6000)).toEqual({ refresh: true, waitMs: null });
		expect(w.check(known, ['s:9'], 20000).refresh).toBe(false);
	});

	it('drops a pending key the list caught up with', () => {
		const w = createUnknownDeviceWatch(5000);
		w.check(known, ['s:8'], 0);
		expect(w.check(known, ['s:9'], 1000).waitMs).toBe(4000);
		const grown = new Set([...known, 's:9']);
		expect(w.check(grown, [], 6000)).toEqual({ refresh: false, waitMs: null });
	});
});
