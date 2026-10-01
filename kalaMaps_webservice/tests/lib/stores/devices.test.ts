import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { selectedDevices, selectStartDevice } from '$lib/stores/devices';

const A = { serverId: 's1', deviceId: 7 };
const B = { serverId: 's1', deviceId: 8 };

describe('selectStartDevice', () => {
	beforeEach(() => selectedDevices.setAll([A, B]));

	it('selects the first key that names a device and restores the replaced selection', () => {
		const restore = selectStartDevice(['s2:8', 's1:8', 's1:7'], [A, B]);
		expect(get(selectedDevices)).toEqual([B]);
		restore();
		expect(get(selectedDevices)).toEqual([A, B]);
	});

	it('leaves the selection alone when no key names a device', () => {
		for (const key of [null, undefined, '', 's2:8', 'bogus']) {
			selectStartDevice([key], [A, B])();
			expect(get(selectedDevices)).toEqual([A, B]);
		}
	});
});
