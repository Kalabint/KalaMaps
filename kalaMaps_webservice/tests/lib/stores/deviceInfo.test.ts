import { describe, it, expect, vi } from 'vitest';
import { get } from 'svelte/store';
import { LiveData } from '$lib/stores/shared';
import { deviceInfo, loadDeviceDetails } from '$lib/stores/deviceInfo';

const AT = '2026-12-01T10:00:00Z';
const at = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString();

const snapshot = {
	serverId: 'tc',
	devices: [{ deviceId: 1, status: 'online', lastUpdate: AT, fixTime: AT, battery: 80 }],
	phones: [
		{
			serverId: 'osmand',
			deviceId: 2,
			values: { batteryLevel: { value: 55, at: Date.parse(AT) } }
		}
	]
};

const fix = (key: string, min: number, attributes: Record<string, unknown>) =>
	LiveData.update((live) => ({
		...live,
		positions: {
			...live.positions,
			[key]: { deviceId: Number(key.split(':')[1]), fixTime: at(min), attributes } as never
		}
	}));

describe('deviceInfo: the power readout', () => {
	it('stands at the value of the newest fix that had one', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(snapshot))));
		await loadDeviceDetails();
		const stop = deviceInfo.subscribe(() => {});
		const of = (key: string) => get(deviceInfo).byDevice[key];
		// a phone's stored value alone makes no entry: it says nothing of its state
		expect(of('osmand:2')).toBeUndefined();

		fix('osmand:2', 5, {});
		expect(of('osmand:2').battery).toBe(55);
		fix('osmand:2', 10, { batteryLevel: 40, charge: true, ignition: false });
		fix('osmand:2', 11, {});
		expect(of('osmand:2')).toMatchObject({ battery: 40, charging: true, ignition: false });
		// an older fix arriving late does not take it back
		fix('osmand:2', 8, { batteryLevel: 90, power: 12.6 });
		expect(of('osmand:2')).toMatchObject({ battery: 40, supplyVolts: 12.6 });

		// the same for a Traccar device and its snapshot
		fix('tc:1', 20, { batteryLevel: 30 });
		fix('tc:1', 21, {});
		expect(of('tc:1').battery).toBe(30);
		await loadDeviceDetails();
		expect(of('tc:1').battery).toBe(30);
		stop();
	});
});
