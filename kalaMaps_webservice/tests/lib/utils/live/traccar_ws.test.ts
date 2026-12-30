import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';

// The relay tags each frame with its upstream's server id; LiveData is keyed by
// (serverId, deviceId), so one id on two servers stays two entries.

let stores: typeof import('$lib/stores/shared');
let info: typeof import('$lib/stores/deviceInfo');
let deliver: (frame: unknown) => void;
let sockets: FakeSocket[];
let ws: typeof import('$lib/utils/live/traccar_ws');

class FakeSocket {
	static CLOSED = 3;
	static OPEN = 1;
	readyState = 1;
	sent: string[] = [];
	onmessage: ((e: { data: string }) => void) | null = null;
	onopen: (() => void) | null = null;
	onerror = null;
	onclose: ((e?: { code: number }) => void) | null = null;
	constructor() {
		deliver = (frame) => this.onmessage?.({ data: JSON.stringify(frame) });
		sockets.push(this);
	}
	send(m: string) {
		this.sent.push(m);
	}
	close() {
		this.readyState = 3;
		this.onclose?.({ code: 1005 });
	}
}

beforeEach(async () => {
	vi.resetModules();
	sockets = [];
	vi.stubGlobal('WebSocket', FakeSocket);
	stores = await import('$lib/stores/shared');
	info = await import('$lib/stores/deviceInfo');
	ws = await import('$lib/utils/live/traccar_ws');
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

	it('counts the relay hint and touches no live data', () => {
		deliver({ devicesChanged: true });
		expect(get(stores.deviceListHint)).toBe(1);
		expect(get(stores.LiveData).positions).toEqual({});
	});

	it('takes nothing of a gone device from the upstream', async () => {
		const { goneDevices } = await import('$lib/stores/devices');
		goneDevices.set(new Set(['trc:1']));
		deliver({ serverId: 'trc', devices: [{ id: 1, name: 'A' }], positions: [pos(1, 1), pos(2, 2)] });
		const live = get(stores.LiveData);
		expect(Object.keys(live.positions)).toEqual(['trc:2']);
		expect(live.devices).toEqual({});
	});

	it('drops a frame without serverId: its ids cannot be keyed', () => {
		deliver({ positions: [pos(1, 1)] });
		expect(get(stores.LiveData).positions).toEqual({});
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

describe('traccar_ws follow frame', () => {
	const follows = (s: FakeSocket) => s.sent.map((m) => JSON.parse(m));

	it('is sent on open, on every followDevice change, and again after a reconnect', () => {
		vi.useFakeTimers();
		try {
			// Connecting: a change before the open is not sent, the open sends the value.
			sockets[0].readyState = 0;
			stores.followDevice.set('osmand:3');
			sockets[0].readyState = FakeSocket.OPEN;
			sockets[0].onopen?.();
			expect(follows(sockets[0])).toEqual([{ follow: 'osmand:3' }]);
			stores.followDevice.set('osmand:4');
			stores.followDevice.set(null);
			expect(follows(sockets[0])).toEqual([
				{ follow: 'osmand:3' },
				{ follow: 'osmand:4' },
				{ follow: null }
			]);
			stores.followDevice.set('osmand:5');
			sockets[0].readyState = FakeSocket.CLOSED;
			sockets[0].onclose?.({ code: 1006 });
			vi.advanceTimersByTime(1000);
			expect(sockets).toHaveLength(2);
			sockets[1].readyState = FakeSocket.OPEN;
			sockets[1].onopen?.();
			expect(follows(sockets[1])).toEqual([{ follow: 'osmand:5' }]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('is not sent while the socket is not open', () => {
		sockets[0].readyState = 0;
		stores.followDevice.set('osmand:3');
		expect(sockets[0].sent).toEqual([]);
	});
});

describe('resyncTRCWebSocket', () => {
	it('opens anew at once without a lost connection, and a loss right after still says so', () => {
		const seen: boolean[] = [];
		const stop = stores.websocket_connection_lost.subscribe((lost) => seen.push(lost));
		ws.resyncTRCWebSocket();
		expect(sockets).toHaveLength(2);
		expect(sockets[0].readyState).toBe(3);
		expect(seen).not.toContain(true);
		sockets[1].onopen?.();
		sockets[1].close();
		expect(get(stores.websocket_connection_lost)).toBe(true);
		stop();
	});
});

describe('traccar_ws and a batch', () => {
	const at = (id: number, s: number) => ({ ...pos(1, id), fixTime: `2030-01-01T00:00:0${s}Z` });

	it('keeps every fix of an update, oldest first, the newest as the position', () => {
		deliver({ serverId: 'osm', positions: [at(2, 2), at(3, 3), at(1, 1)] });
		const p = get(stores.LiveData).positions['osm:1'];
		expect(p.id).toBe(3);
		expect(p.fixes!.map((f) => f.id)).toEqual([1, 2, 3]);
		deliver({ serverId: 'osm', positions: [at(4, 4)] });
		expect(get(stores.LiveData).positions['osm:1'].fixes).toBeUndefined();
	});
});

describe('stored and live positions of one device', () => {
	const at = (id: number, time: string, stored?: boolean) => ({
		...pos(1, id),
		fixTime: time,
		...(stored ? { stored } : {})
	});
	const held = () => get(stores.LiveData).positions['trc:1'];
	const send = (p: object) => deliver({ serverId: 'trc', positions: [p] });
	const OLD = '2030-01-01T00:00:00Z';
	const NEW = '2030-01-08T00:00:00Z';

	it('places a device without a live feed, and a newer live fix takes over', () => {
		send(at(1, OLD, true));
		expect(held()).toMatchObject({ id: 1, stored: true });
		send(at(2, NEW));
		expect(held().id).toBe(2);
		expect(held().stored).toBeUndefined();
	});

	it('keeps the stored fix over an older live one', () => {
		send(at(1, NEW, true));
		send(at(2, OLD));
		expect(held().id).toBe(1);
	});

	it('follows the later frame between two live fixes, also with the clock set back', () => {
		send(at(1, NEW));
		send(at(2, OLD));
		expect(held().id).toBe(2);
	});

	it('takes the live one of the same fix time, in either order', () => {
		send(at(1, OLD, true));
		send(at(2, OLD));
		send(at(3, OLD, true));
		expect(held().id).toBe(2);
	});

	it('has the followed device live only with a fix that comes in from it', async () => {
		const live = () => get(info.followedLive);
		stores.followDevice.set('trc:1');
		expect(live()).toBe(false);
		send(at(1, OLD, true));
		expect(live()).toBe(false);
		send(at(2, NEW));
		expect(live()).toBe(true);
		deliver({ serverId: 'trc', devices: [{ id: 1, status: 'offline' }] });
		expect(live()).toBe(false);
	});
});

describe('traccar_ws while the session is reported gone', () => {
	it('closes the socket, delivers nothing and opens none until resumed', () => {
		ws.suspendTRCWebSocket();
		expect(sockets[0].readyState).toBe(3);
		expect(get(stores.websocket_connection_lost)).toBe(true);
		deliver({ serverId: 'trc', positions: [pos(1, 5)] });
		expect(get(stores.LiveData)?.positions?.['trc:1']).toBeUndefined();
		ws.openTRCWebSocket();
		expect(sockets).toHaveLength(1);
		ws.resumeTRCWebSocket();
		expect(sockets).toHaveLength(2);
	});

	it('resume without a suspension opens nothing', () => {
		sockets[0].readyState = 3;
		ws.resumeTRCWebSocket();
		expect(sockets).toHaveLength(1);
	});
});
