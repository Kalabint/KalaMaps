import { describe, expect, it } from 'vitest';
import { hiddenKeys, shownDevices } from '$lib/utils/deviceLooks';
import { startDevice } from '$lib/utils/deviceGroups';
import { normalizeUserPrefs } from '$lib/userPrefs';
import { deviceCss, setDeviceOrder, setOwnColors } from '$lib/utils/deviceColor';

const list = [
	{ serverId: 'a', id: 1 },
	{ serverId: 'a', id: 2, hidden: true as const },
	{ serverId: 'a', id: 3 }
];
const ids = (l: { id: number }[]) => l.map((d) => d.id);

describe('the one place that leaves hidden devices out', () => {
	it('keeps what is shown, and the hidden one an address names', () => {
		expect(ids(shownDevices(list, null))).toEqual([1, 3]);
		expect(ids(shownDevices(list, 'a:2'))).toEqual([1, 2, 3]);
		expect(ids(shownDevices(list, 'a:9'))).toEqual([1, 3]);
	});

	it('reads the flag from the looks, where absent is shown', () => {
		const looks = normalizeUserPrefs({
			deviceLooks: { 'a:2': { hidden: true }, 'a:3': { hidden: false, atStart: false } }
		}).deviceLooks;
		expect(hiddenKeys(looks)).toEqual(['a:2']);
		expect(looks['a:3']).toEqual({ atStart: false });
	});

	it('leaves a hidden main device to be picked over as if there were none', () => {
		const rows = shownDevices(list, null).map((d) => ({
			key: `a:${d.id}`,
			name: `D${d.id}`,
			serverId: 'a',
			lastFixMs: d.id
		}));
		expect(startDevice(rows, null, 'a:2')).toBe(startDevice(rows, null, null));
	});

	it('moves no colour: the order counts every device', () => {
		setOwnColors({});
		setDeviceOrder(list.map((d) => ({ serverId: d.serverId, deviceId: d.id })));
		const all = [1, 2, 3].map((deviceId) => deviceCss({ serverId: 'a', deviceId }));
		expect(new Set(all).size).toBe(3);
		expect(deviceCss({ serverId: 'a', deviceId: 3 })).toBe(all[2]);
	});
});
