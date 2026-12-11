import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';

// The relay tags each frame with its upstream's server id; LiveData is keyed by
// (serverId, deviceId), so one id on two servers stays two entries.

let stores: typeof import('$lib/stores/shared');
let info: typeof import('$lib/stores/deviceInfo');
let deliver: (frame: unknown) => void;

beforeEach(async () => {
	vi.resetModules();
	class FakeWS {
		static CLOSED = 3;
		static OPEN = 1;
		readyState = 1;
		onmessage: ((e: { data: string }) => void) | null = null;
		onopen = null;
		onerror = null;
		onclose = null;
		constructor() {
			deliver = (frame) => this.onmessage?.({ data: JSON.stringify(frame) });
		}
	}
	vi.stubGlobal('WebSocket', FakeWS);
	stores = await import('$lib/stores/shared');
	info = await import('$lib/stores/deviceInfo');
	const ws = await import('$lib/utils/live/traccar_ws');
	ws.openTRCWebSocket();
});

const pos = (deviceId: number, speed: number) => ({
	id: speed,
	deviceId,
	latitude: 47,
	longitude: 8,
	speed
});

describe('traccar_ws frames to LiveData keys', () => {
	it('keeps the same device id on two servers apart', () => {
		deliver({ serverId: 'trc', devices: [{ id: 1, name: 'A', status: 'online' }], positions: [pos(1, 1)] });
		deliver({ serverId: 'osm', devices: [{ id: 1, name: 'B' }], positions: [pos(1, 2)] });
		const live = get(stores.LiveData);
		expect(Object.keys(live.devices).sort()).toEqual(['osm:1', 'trc:1']);
		expect(live.devices['trc:1'].name).toBe('A');
		expect(live.devices['osm:1'].name).toBe('B');
		expect(live.positions['trc:1'].speed).toBe(1);
		expect(live.positions['osm:1'].speed).toBe(2);
		expect(live.positions['osm:1'].serverId).toBe('osm');
		expect(live.devices['trc:1'].positionId).toBe(1);
		expect(live.devices['osm:1'].positionId).toBe(2);
	});

	it('drops a frame without serverId while the live server is unknown', () => {
		deliver({ positions: [pos(1, 1)] });
		expect(get(stores.LiveData).positions).toEqual({});
	});

	it('falls back to the live server for a frame without serverId once it is known', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ serverId: 'trc', devices: [] })))
		);
		await info.loadDeviceDetails();
		deliver({ positions: [pos(1, 3)] });
		expect(Object.keys(get(stores.LiveData).positions)).toEqual(['trc:1']);
	});

	it('merges the device snapshot and the live frames per ref in deviceInfo', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							serverId: 'trc',
							devices: [{ deviceId: 1, status: 'offline', lastUpdate: null }]
						})
					)
			)
		);
		await info.loadDeviceDetails();
		deliver({ serverId: 'osm', devices: [{ id: 1, status: 'online' }] });
		const byDevice = get(info.deviceInfo).byDevice;
		expect(byDevice['trc:1'].status).toBe('offline');
		expect(byDevice['osm:1'].status).toBe('online');
	});

	it('an osmand frame keeps its device card fields across position-only frames', () => {
		deliver({ serverId: 'trc', devices: [{ id: 1, name: 'T', status: 'online' }], positions: [pos(1, 1)] });
		deliver({
			serverId: 'osmand',
			devices: [{ id: 1, name: 'Phone', status: 'online', lastUpdate: '2025-01-01T00:00:00.000Z' }],
			positions: [{ ...pos(1, 5), attributes: { batteryLevel: 80 } }]
		});
		deliver({ serverId: 'osmand', positions: [pos(1, 7)] });
		const live = get(stores.LiveData);
		expect(live.devices['osmand:1']).toMatchObject({ name: 'Phone', status: 'online', serverId: 'osmand' });
		expect(live.devices['osmand:1'].positionId).toBe(7);
		expect(live.positions['osmand:1'].speed).toBe(7);
		expect(live.positions['trc:1'].speed).toBe(1);
		expect(live.devices['trc:1'].name).toBe('T');
	});
});
