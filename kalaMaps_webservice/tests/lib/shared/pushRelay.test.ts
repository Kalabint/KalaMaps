import { describe, it, expect, vi } from 'vitest';
import {
	createPushRelay,
	PUSH_ONLINE_MS,
	pushEventFrame,
	pushInitialFrames,
	type PushLatestRow,
	type PushRelayDeps
} from '../../../src/lib/shared/pushRelay';
import type { PushEvent, PushPosition } from '../../../src/lib/shared/pushBus';

const pos = (deviceId: number, fixTime = '2025-01-01T00:00:00.000Z'): PushPosition => ({
	id: Date.parse(fixTime),
	deviceId,
	fixTime,
	deviceTime: fixTime,
	serverTime: fixTime,
	latitude: 47,
	longitude: 8,
	speed: 1,
	course: 0,
	altitude: 400,
	accuracy: 5,
	attributes: { batteryLevel: 50 },
	valid: true
});
const event = (deviceId: number, fixTime?: string): PushEvent => ({
	serverId: 'osmand',
	deviceId,
	positions: [pos(deviceId, fixTime)]
});

/** A relay wired to a hand-driven bus; grants per user are plain variables. */
function harness(over: Partial<PushRelayDeps> & { grants?: { current: Set<number> | null } } = {}) {
	let listener: ((e: PushEvent) => void) | null = null;
	const sent: string[] = [];
	const grants = over.grants ?? { current: new Set([1]) };
	let tick: () => void = () => {};
	let stopped = false;
	const relay = createPushRelay({
		every: (fn) => {
			tick = fn;
			return () => {
				stopped = true;
			};
		},
		subscribe: (l) => {
			listener = l;
			return () => {
				listener = null;
			};
		},
		loadAllowed: async () => grants.current,
		loadLatest: async () => [],
		send: (f) => sent.push(f),
		view: () => ({ shareScoped: false }),
		...over
	});
	const emit = async (e: PushEvent) => {
		listener?.(e);
		await new Promise((r) => setTimeout(r, 0));
	};
	return {
		relay,
		sent,
		emit,
		grants,
		listening: () => listener !== null,
		tick: () => tick(),
		timerStopped: () => stopped
	};
}

describe('pushEventFrame', () => {
	it('tags the frame with the server id and keeps Traccar position fields', () => {
		const f = JSON.parse(pushEventFrame(event(1), null) as string);
		expect(f.serverId).toBe('osmand');
		expect(f.positions[0]).toMatchObject({ deviceId: 1, latitude: 47, valid: true });
		expect(f.positions[0].attributes.batteryLevel).toBe(50);
	});

	it('admin (null) sees all, a set only its devices', () => {
		expect(pushEventFrame(event(2), null)).not.toBeNull();
		expect(pushEventFrame(event(2), new Set([1]))).toBeNull();
		expect(pushEventFrame(event(1), new Set([1]))).not.toBeNull();
		expect(pushEventFrame(event(1), new Set())).toBeNull();
	});

	it('honours the view window, also for admin', () => {
		const w = {
			viewFromMs: Date.parse('2025-01-01T00:00:00Z'),
			viewToMs: Date.parse('2025-01-02T00:00:00Z'),
			shareScoped: false
		};
		expect(pushEventFrame(event(1, '2025-01-01T12:00:00.000Z'), null, w)).not.toBeNull();
		expect(pushEventFrame(event(1, '2024-12-31T23:59:59.000Z'), null, w)).toBeNull();
		expect(pushEventFrame(event(1, '2025-01-02T00:00:01.000Z'), null, w)).toBeNull();
	});

	it('a share-scoped socket gets no push frames', () => {
		expect(pushEventFrame(event(1), null, { shareScoped: true })).toBeNull();
	});
});

describe('createPushRelay delivery', () => {
	it('reaches an admin and a granted user, not an ungranted one', async () => {
		const admin = harness({ grants: { current: null } });
		const granted = harness({ grants: { current: new Set([1]) } });
		const ungranted = harness({ grants: { current: new Set([2]) } });
		for (const h of [admin, granted, ungranted]) await h.emit(event(1));
		expect(admin.sent).toHaveLength(1);
		expect(granted.sent).toHaveLength(1);
		expect(JSON.parse(granted.sent[0]).serverId).toBe('osmand');
		expect(ungranted.sent).toEqual([]);
	});

	it('a revoked grant stops delivery after refresh, not before', async () => {
		const h = harness();
		await h.emit(event(1));
		h.grants.current = new Set();
		await h.emit(event(1));
		expect(h.sent).toHaveLength(2);
		await h.relay.refresh();
		await h.emit(event(1));
		expect(h.sent).toHaveLength(2);
	});

	it('a new grant is picked up by refresh', async () => {
		const h = harness({ grants: { current: new Set() } });
		await h.emit(event(1));
		h.grants.current = new Set([1]);
		await h.relay.refresh();
		await h.emit(event(1));
		expect(h.sent).toHaveLength(1);
	});

	it('a failed authorisation lookup denies the event and is retried on the next one', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		let fail = true;
		const h = harness({
			loadAllowed: async () => {
				if (fail) throw new Error('db down');
				return new Set([1]);
			}
		});
		await h.emit(event(1));
		expect(h.sent).toEqual([]);
		fail = false;
		await h.emit(event(1));
		expect(h.sent).toHaveLength(1);
		err.mockRestore();
	});

	it('a failed refresh keeps the previous set', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		let fail = false;
		const h = harness({
			loadAllowed: async () => {
				if (fail) throw new Error('db down');
				return new Set([1]);
			}
		});
		await h.emit(event(1));
		fail = true;
		await h.relay.refresh();
		await h.emit(event(1));
		expect(h.sent).toHaveLength(2);
		err.mockRestore();
	});

	it('dispose unsubscribes', () => {
		const h = harness();
		expect(h.listening()).toBe(true);
		h.relay.dispose();
		expect(h.listening()).toBe(false);
	});
});

describe('initial state', () => {
	const now = Date.parse('2025-01-01T00:10:00.000Z');
	const rows: PushLatestRow[] = [
		{ serverId: 'osmand', deviceId: 1, name: 'Fresh', position: pos(1, '2025-01-01T00:08:00.000Z') },
		{ serverId: 'osmand', deviceId: 2, name: 'Stale', position: pos(2, '2025-01-01T00:04:00.000Z') },
		{ serverId: 'osmand', deviceId: 3, name: 'Never', position: null },
		{ serverId: 'phones', deviceId: 1, name: 'Other', position: pos(1, '2025-01-01T00:09:00.000Z') }
	];

	it('devices with status and lastUpdate plus the newest fix, one frame per server', () => {
		const frames = pushInitialFrames(rows, () => null, now).map((f) => JSON.parse(f));
		expect(frames.map((f) => f.serverId)).toEqual(['osmand', 'phones']);
		const o = frames[0];
		expect(o.devices).toEqual([
			{ id: 1, name: 'Fresh', status: 'online', lastUpdate: '2025-01-01T00:08:00.000Z' },
			{ id: 2, name: 'Stale', status: 'offline', lastUpdate: '2025-01-01T00:04:00.000Z' },
			{ id: 3, name: 'Never', status: 'offline', lastUpdate: null }
		]);
		expect(o.positions.map((p: PushPosition) => p.deviceId)).toEqual([1, 2]);
	});

	it('only the allowed devices of each server', () => {
		const frames = pushInitialFrames(
			rows,
			(s) => (s === 'osmand' ? new Set([2]) : new Set()),
			now
		).map((f) => JSON.parse(f));
		expect(frames).toHaveLength(1);
		expect(frames[0].devices.map((d: { id: number }) => d.id)).toEqual([2]);
	});

	it('sendInitial sends on connect using the cached authorisation', async () => {
		const h = harness({
			loadAllowed: async (server) => (server === 'osmand' ? new Set([1]) : new Set()),
			loadLatest: async () => rows,
			now: () => now
		});
		await h.relay.sendInitial();
		expect(h.sent).toHaveLength(1);
		const f = JSON.parse(h.sent[0]);
		expect(f.serverId).toBe('osmand');
		expect(f.devices).toHaveLength(1);
		expect(f.positions[0].deviceId).toBe(1);
	});

	it('sendInitial reaches an admin (null = all devices) with and without stored fixes', async () => {
		const h = harness({
			grants: { current: null },
			loadLatest: async () => rows,
			now: () => now
		});
		await h.relay.sendInitial();
		const frames = h.sent.map((f) => JSON.parse(f));
		expect(frames.map((f) => f.serverId)).toEqual(['osmand', 'phones']);
		expect(frames[0].devices.map((d: { id: number }) => d.id)).toEqual([1, 2, 3]);
		const noFix = harness({
			grants: { current: null },
			loadLatest: async () => [rows[2]],
			now: () => now
		});
		await noFix.relay.sendInitial();
		expect(JSON.parse(noFix.sent[0]).devices).toHaveLength(1);
	});

	it('sendInitial gives a granted user only the granted devices, an ungranted server nothing', async () => {
		const h = harness({
			grants: { current: new Set([2]) },
			loadLatest: async () => rows,
			now: () => now
		});
		await h.relay.sendInitial();
		expect(h.sent).toHaveLength(1);
		const f = h.sent.map((x) => JSON.parse(x));
		expect(f[0].devices.map((d: { id: number }) => d.id)).toEqual([2]);
		const none = harness({
			loadAllowed: async () => new Set<number>(),
			loadLatest: async () => rows,
			now: () => now
		});
		await none.relay.sendInitial();
		expect(none.sent).toEqual([]);
	});

	it('a share-scoped socket gets no initial frame', async () => {
		const h = harness({
			loadLatest: async () => rows,
			view: () => ({ shareScoped: true })
		});
		await h.relay.sendInitial();
		expect(h.sent).toEqual([]);
	});
});

describe('push device status', () => {
	const T0 = Date.parse('2025-01-01T00:00:00.000Z');

	it('each event frame marks the device online with its newest fix and no name', () => {
		const ev: PushEvent = {
			serverId: 'osmand',
			deviceId: 1,
			positions: [pos(1, '2025-01-01T00:00:05.000Z'), pos(1, '2025-01-01T00:00:09.000Z')]
		};
		const f = JSON.parse(pushEventFrame(ev, null) as string);
		expect(f.devices).toEqual([
			{ id: 1, status: 'online', lastUpdate: '2025-01-01T00:00:09.000Z' }
		]);
	});

	it('goes offline once after PUSH_ONLINE_MS without a fix, online again on the next fix', async () => {
		let t = T0;
		const h = harness({ grants: { current: null }, now: () => t });
		await h.emit(event(1, '2025-01-01T00:00:00.000Z'));
		expect(h.sent).toHaveLength(1);
		t = T0 + PUSH_ONLINE_MS - 1;
		h.tick();
		expect(h.sent).toHaveLength(1);
		t = T0 + PUSH_ONLINE_MS;
		h.tick();
		expect(h.sent).toHaveLength(2);
		expect(JSON.parse(h.sent[1])).toEqual({
			serverId: 'osmand',
			devices: [{ id: 1, status: 'offline' }]
		});
		h.tick();
		expect(h.sent).toHaveLength(2);
		await h.emit(event(1, '2025-01-01T00:06:00.000Z'));
		expect(h.sent).toHaveLength(3);
		t = T0 + 6 * 60_000 + PUSH_ONLINE_MS;
		h.tick();
		expect(h.sent).toHaveLength(4);
	});

	it('an online device from the initial frame goes offline too; dispose stops the timer', async () => {
		let t = Date.parse('2025-01-01T00:10:00.000Z');
		const h = harness({
			grants: { current: null },
			loadLatest: async () => [
				{ serverId: 'osmand', deviceId: 1, name: 'A', position: pos(1, '2025-01-01T00:08:00.000Z') },
				{ serverId: 'osmand', deviceId: 2, name: 'B', position: pos(2, '2025-01-01T00:01:00.000Z') }
			],
			now: () => t
		});
		await h.relay.sendInitial();
		expect(h.sent).toHaveLength(1);
		t += 3 * 60_000;
		h.tick();
		expect(h.sent).toHaveLength(2);
		expect(JSON.parse(h.sent[1]).devices).toEqual([{ id: 1, status: 'offline' }]);
		h.relay.dispose();
		expect(h.timerStopped()).toBe(true);
	});
});
