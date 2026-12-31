import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';

let mod: typeof import('$lib/utils/live/deviceList');
let shared: typeof import('$lib/stores/shared');
let devices: typeof import('$lib/stores/devices');

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetModules();
	mod = await import('$lib/utils/live/deviceList');
	shared = await import('$lib/stores/shared');
	devices = await import('$lib/stores/devices');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const dev = (id: number, name = `D${id}`, disabled = false) => ({
	serverId: 's',
	id,
	name,
	disabled
});
const ref = (deviceId: number) => ({ serverId: 's', deviceId });
const fix = (deviceId: number) => ({ id: 1, deviceId, latitude: 47, longitude: 8 });

describe('goneAfter', () => {
	it('adds what left the list and takes back what is listed again', () => {
		const gone = mod.goneAfter(new Set(), ['s:1', 's:2'], new Set(['s:2', 's:3']));
		expect([...gone]).toEqual(['s:1']);
		expect([...mod.goneAfter(gone, ['s:2', 's:3'], new Set(['s:1']))]).toEqual(['s:2', 's:3']);
	});
});

describe('listChanged', () => {
	it('sees a removal, a new name and a switch, not the order', () => {
		const held = [dev(1), dev(2)];
		expect(mod.listChanged(held, [dev(2), dev(1)])).toBe(false);
		expect(mod.listChanged(held, [dev(1)])).toBe(true);
		expect(mod.listChanged(held, [dev(1), dev(2, 'Other')])).toBe(true);
		expect(mod.listChanged(held, [dev(1), dev(2, 'D2', true)])).toBe(true);
		expect(mod.listChanged(held, [dev(1), { ...dev(2), category: 'van' }])).toBe(true);
		expect(mod.listChanged(held, [dev(1), { ...dev(2), edited: ['name'] }])).toBe(true);
	});
});

describe('takeList', () => {
	beforeEach(() => {
		mod.takeList([dev(1), dev(2), dev(3)]);
		shared.LiveData.set({
			devices: { 's:1': { id: 1 }, 's:2': { id: 2 } },
			positions: { 's:1': fix(1), 's:2': fix(2) },
			events: []
		});
		shared.scatterplot_data.set(
			['s:1', 's:2'].map((key) => ({
				key,
				position: [8, 47],
				size: 5,
				color: [],
				timestamp: undefined
			}))
		);
	});

	it('takes a gone device out of the selection, the follow, the positions and the trail', () => {
		devices.selectedDevices.setAll([ref(1), ref(2)]);
		shared.followDevice.set('s:1');
		mod.takeList([dev(2), dev(3)]);
		expect(get(devices.selectedDevices)).toEqual([ref(2)]);
		expect(get(shared.followDevice)).toBeNull();
		expect(Object.keys(get(shared.LiveData).positions)).toEqual(['s:2']);
		expect(Object.keys(get(shared.LiveData).devices)).toEqual(['s:2']);
		expect(get(shared.scatterplot_data).map((p) => p.key)).toEqual(['s:2']);
		devices.selectedDevices.toggle(ref(1), true);
		devices.selectedDevices.setAll([ref(1), ref(2)]);
		expect(get(devices.selectedDevices)).toEqual([ref(2)]);
	});

	it('leaves a selection emptied this way empty', () => {
		devices.selectedDevices.setAll([ref(1)]);
		mod.takeList([dev(2), dev(3)]);
		devices.selectedDevices.seedOnce([ref(2), ref(3)]);
		expect(get(devices.selectedDevices)).toEqual([]);
	});

	it('keeps the selection and the follow of a renamed or switched off device', () => {
		devices.selectedDevices.setAll([ref(1), ref(2)]);
		shared.followDevice.set('s:1');
		mod.takeList([dev(1, 'Other'), dev(2, 'D2', true), dev(3)]);
		expect(get(devices.selectedDevices)).toEqual([ref(1), ref(2)]);
		expect(get(shared.followDevice)).toBe('s:1');
	});

	it('opens the socket anew for a device that joins, for no other change', async () => {
		const ws = await import('$lib/utils/live/traccar_ws');
		const resync = vi.spyOn(ws, 'resyncTRCWebSocket');
		mod.takeList([dev(1, 'Other'), dev(2)]);
		expect(resync).not.toHaveBeenCalled();
		mod.takeList([dev(1), dev(2), dev(4)]);
		expect(resync).toHaveBeenCalledTimes(1);
	});

	it('lets a device that is listed again be selected', () => {
		mod.takeList([dev(2), dev(3)]);
		mod.takeList([dev(1), dev(2), dev(3)]);
		devices.selectedDevices.setAll([ref(1)]);
		expect(get(devices.selectedDevices)).toEqual([ref(1)]);
	});
});

describe('stillListed', () => {
	it('leaves out the gone rows and takes the list name', () => {
		const rows = [
			{ key: 's:1', name: 'D1' },
			{ key: 's:2', name: 'D2' }
		];
		expect(mod.stillListed(rows, [dev(2, 'Other')], new Set(['s:1']))).toEqual([
			{ key: 's:2', name: 'Other' }
		]);
	});
});

describe('createAsker', () => {
	it('runs at most once in 5 s, counting the load, with one run after', () => {
		const run = vi.fn();
		const asker = mod.createAsker(run, () => false);
		asker.ask();
		asker.ask();
		expect(run).not.toHaveBeenCalled();
		vi.advanceTimersByTime(5000);
		expect(run).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(60_000);
		expect(run).toHaveBeenCalledTimes(1);
		asker.ask();
		expect(run).toHaveBeenCalledTimes(2);
	});

	it('waits while a load runs', () => {
		const run = vi.fn();
		let busy = true;
		const asker = mod.createAsker(run, () => busy);
		vi.advanceTimersByTime(10_000);
		asker.ask();
		vi.advanceTimersByTime(10_000);
		expect(run).not.toHaveBeenCalled();
		busy = false;
		vi.advanceTimersByTime(5000);
		expect(run).toHaveBeenCalledTimes(1);
	});
});

describe('followDeviceList', () => {
	it('asks on the hint and the reconnect, and reloads only for another list', async () => {
		let answer = [dev(1)];
		const fetch = vi.fn(async () => new Response(JSON.stringify(answer)));
		vi.stubGlobal('fetch', fetch);
		const reload = vi.fn(async () => {});
		const stop = mod.followDeviceList({ held: () => [dev(1)], reload, busy: () => false });

		await vi.advanceTimersByTimeAsync(6000);
		expect(fetch).not.toHaveBeenCalled();
		shared.deviceListHint.update((n) => n + 1);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(reload).not.toHaveBeenCalled();

		answer = [];
		shared.websocket_connection_lost.set(true);
		shared.websocket_connection_lost.set(false);
		await vi.advanceTimersByTimeAsync(5000);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(reload).toHaveBeenCalledTimes(1);

		stop();
		shared.deviceListHint.update((n) => n + 1);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(fetch).toHaveBeenCalledTimes(2);
	});
});

describe('a hidden device', () => {
	it('is gone from the open page, also where it was never listed, and comes back', () => {
		mod.takeList([dev(1)], [dev(2)]);
		expect([...get(devices.goneDevices)]).toEqual(['s:2']);
		mod.takeList([dev(1), dev(2)]);
		expect([...get(devices.goneDevices)]).toEqual([]);
		devices.selectedDevices.setAll([ref(1), ref(2)]);
		mod.takeList([dev(1)], [dev(2)]);
		expect(get(devices.selectedDevices)).toEqual([ref(1)]);
	});

	it('is one the address names while it is listed, so it stays', () => {
		mod.takeList([dev(1), dev(2)], [dev(2)]);
		expect([...get(devices.goneDevices)]).toEqual([]);
	});

	it('changes the list', () => {
		expect(mod.listChanged([dev(1)], [{ ...dev(1), hidden: true as const }])).toBe(true);
	});
});

describe('dropDisabled', () => {
	it('takes hidden disabled devices out of the selection, the follow and the open drive', async () => {
		const route = await import('$lib/stores/pointRoute');
		devices.selectedDevices.setAll([ref(1), ref(2)]);
		shared.followDevice.set('s:2');
		route.pointRouteStats.set({ serverId: 's', deviceId: 2 } as never);
		mod.dropDisabled([dev(1), dev(2, 'D2', true)]);
		expect(get(devices.selectedDevices)).toEqual([ref(1)]);
		expect(get(shared.followDevice)).toBeNull();
		expect(get(route.pointRouteStats)).toBeNull();
		// Not gone: the pref off again, it can be chosen as before.
		devices.selectedDevices.toggle(ref(2), true);
		expect(get(devices.selectedDevices)).toEqual([ref(1), ref(2)]);
	});
});
