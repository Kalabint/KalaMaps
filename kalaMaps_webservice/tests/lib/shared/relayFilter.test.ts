import { describe, it, expect } from 'vitest';
import { filterFrame, filterShareFrame, tagFrame } from '$lib/shared/relayFilter';

// The relay authenticates upstream with a shared service token, so the raw feed
// carries EVERY device on the server. filterFrame is the boundary that strips a
// viewer down to their km_device_access set — these pin that it never leaks.

const frame = (o: unknown) => JSON.stringify(o);

describe('filterFrame', () => {
	it('passes the raw frame through unchanged for admins (allowed = null)', () => {
		const raw = frame({ positions: [{ deviceId: 1 }, { deviceId: 999 }] });
		expect(filterFrame(raw, null)).toBe(raw);
	});

	it('takes name and details out of a frame: they come from the device list', () => {
		const raw = frame({
			devices: [{ id: 1, name: 'Another name', category: 'car', model: 'm', status: 'online' }]
		});
		for (const allowed of [null, new Set([1])])
			expect(JSON.parse(filterFrame(raw, allowed)!).devices).toEqual([{ id: 1, status: 'online' }]);
	});

	it('keeps only positions whose deviceId is in the allowed set', () => {
		const raw = frame({ positions: [{ deviceId: 1, x: 1 }, { deviceId: 2 }, { deviceId: 3 }] });
		const out = JSON.parse(filterFrame(raw, new Set([1, 3]))!);
		expect(out.positions.map((p: { deviceId: number }) => p.deviceId)).toEqual([1, 3]);
	});

	it('keeps only devices whose id is in the allowed set', () => {
		const raw = frame({ devices: [{ id: 1 }, { id: 2 }, { id: 5 }] });
		const out = JSON.parse(filterFrame(raw, new Set([2]))!);
		expect(out.devices.map((d: { id: number }) => d.id)).toEqual([2]);
	});

	it('filters events by deviceId too', () => {
		const raw = frame({ events: [{ deviceId: 1, type: 'a' }, { deviceId: 9, type: 'b' }] });
		const out = JSON.parse(filterFrame(raw, new Set([1]))!);
		expect(out.events).toEqual([{ deviceId: 1, type: 'a' }]);
	});

	it('returns null when nothing in the frame is visible (send nothing)', () => {
		const raw = frame({ positions: [{ deviceId: 7 }], devices: [{ id: 7 }] });
		expect(filterFrame(raw, new Set([1, 2]))).toBeNull();
	});

	it('returns null for an empty allowed set (user with no granted devices)', () => {
		const raw = frame({ positions: [{ deviceId: 1 }], devices: [{ id: 1 }] });
		expect(filterFrame(raw, new Set())).toBeNull();
	});

	it('drops a device-less or unknown-device event for non-admins', () => {
		const raw = frame({ events: [{ type: 'serverLevel' }, { deviceId: 42, type: 'x' }] });
		expect(filterFrame(raw, new Set([1]))).toBeNull();
	});

	it('keeps only the visible slice of a mixed frame', () => {
		const raw = frame({
			devices: [{ id: 1 }, { id: 2 }],
			positions: [{ deviceId: 1 }, { deviceId: 2 }],
			events: [{ deviceId: 2 }]
		});
		const out = JSON.parse(filterFrame(raw, new Set([1]))!);
		expect(out.devices).toEqual([{ id: 1 }]);
		expect(out.positions).toEqual([{ deviceId: 1 }]);
		expect(out.events).toBeUndefined();
	});

	it('returns null on malformed JSON rather than forwarding it', () => {
		expect(filterFrame('not json{', new Set([1]))).toBeNull();
	});

	describe('windowed share time bounds (view_from … view_to)', () => {
		const MIN = Date.parse('2026-07-14T11:00:00Z'); // view_from
		const MAX = Date.parse('2026-07-14T12:00:00Z'); // view_to
		const pos = (fixTime: string) => frame({ positions: [{ deviceId: 1, fixTime }] });

		it('drops a fix from before view_from (the last-known-position leak)', () => {
			// Traccar pushes the device's last known position on subscribe; here it predates
			// the share window and must never reach the viewer.
			expect(filterFrame(pos('2026-07-13T20:31:00Z'), new Set([1]), MAX, MIN)).toBeNull();
		});

		it('drops a fix from after view_to', () => {
			expect(filterFrame(pos('2026-07-14T13:00:00Z'), new Set([1]), MAX, MIN)).toBeNull();
		});

		it('keeps a fix inside the window', () => {
			const out = JSON.parse(filterFrame(pos('2026-07-14T11:30:00Z'), new Set([1]), MAX, MIN)!);
			expect(out.positions).toHaveLength(1);
		});

		it('keeps fixes exactly on both bounds (inclusive)', () => {
			expect(filterFrame(pos('2026-07-14T11:00:00Z'), new Set([1]), MAX, MIN)).not.toBeNull();
			expect(filterFrame(pos('2026-07-14T12:00:00Z'), new Set([1]), MAX, MIN)).not.toBeNull();
		});

		it('drops a fix with an unparseable fixTime when a bound is set', () => {
			expect(filterFrame(pos('not-a-date'), new Set([1]), MAX, MIN)).toBeNull();
		});

		it('live share (no view_to) still drops pre-window fixes but keeps in-window ones', () => {
			// The open-ended case: view_to null => maxFixTimeMs undefined, only the floor applies.
			expect(filterFrame(pos('2026-07-13T20:31:00Z'), new Set([1]), undefined, MIN)).toBeNull();
			const out = JSON.parse(filterFrame(pos('2026-07-14T11:30:00Z'), new Set([1]), undefined, MIN)!);
			expect(out.positions).toHaveLength(1);
		});
	});
});

describe('filterShareFrame', () => {
	const full = {
		id: 9001,
		deviceId: 7,
		fixTime: '2026-01-01T10:00:00.000+00:00',
		latitude: 47.1,
		longitude: 8.2,
		speed: 12.5,
		course: 90,
		altitude: 430,
		attributes: { batteryLevel: 50, notificationTokens: 'x' },
		address: 'somewhere'
	};
	const SIX = ['fixTime', 'latitude', 'longitude', 'speed', 'course', 'altitude'];

	it('keeps only positions, each with exactly the six keys', () => {
		const raw = frame({
			devices: [{ id: 7, uniqueId: 'IMEI123', status: 'online', attributes: { a: 1 } }],
			positions: [full],
			events: [{ deviceId: 7, type: 'deviceOnline' }]
		});
		const s = filterShareFrame(raw, 7)!;
		const out = JSON.parse(s);
		expect(Object.keys(out)).toEqual(['positions']);
		expect(Object.keys(out.positions[0])).toEqual(SIX);
		expect(out.positions[0].latitude).toBe(47.1);
		for (const bad of ['uniqueId', 'attributes', 'deviceId', '"id"', 'IMEI123', 'status']) {
			expect(s).not.toContain(bad);
		}
	});

	it('omits a key whose source value is absent, without inventing zeros', () => {
		const raw = frame({ positions: [{ deviceId: 7, fixTime: full.fixTime, latitude: 1, longitude: 2 }] });
		const out = JSON.parse(filterShareFrame(raw, 7)!);
		expect(Object.keys(out.positions[0])).toEqual(['fixTime', 'latitude', 'longitude']);
	});

	it('returns null for a devices-only frame (status update / closed window)', () => {
		expect(filterShareFrame(frame({ devices: [{ id: 7, status: 'online' }] }), 7)).toBeNull();
	});

	it('drops other devices and positions outside the window, keeps those inside', () => {
		const at = (iso: string, deviceId = 7) => ({ ...full, deviceId, fixTime: iso });
		const raw = frame({
			positions: [
				at('2026-01-01T08:00:00.000Z'),
				at('2026-01-01T10:00:00.000Z'),
				at('2026-01-01T12:00:00.000Z'),
				at('2026-01-01T10:00:00.000Z', 8)
			]
		});
		const min = Date.parse('2026-01-01T09:00:00.000Z');
		const max = Date.parse('2026-01-01T11:00:00.000Z');
		const out = JSON.parse(filterShareFrame(raw, 7, max, min)!);
		expect(out.positions).toHaveLength(1);
		expect(out.positions[0].fixTime).toBe('2026-01-01T10:00:00.000Z');
		expect(filterShareFrame(frame({ positions: [at('2026-01-01T12:00:00.000Z')] }), 7, max, min)).toBeNull();
	});

	it('returns null for invalid JSON', () => {
		expect(filterShareFrame('not json', 7)).toBeNull();
	});
});

describe('tagFrame', () => {
	it('splices the server id into a raw object frame without reparsing it', () => {
		const raw = '{"positions":[{"deviceId":1}]}';
		expect(tagFrame(raw, 'srvA')).toBe('{"serverId":"srvA","positions":[{"deviceId":1}]}');
		expect(JSON.parse(tagFrame(raw, 'srvA'))).toEqual({
			serverId: 'srvA',
			positions: [{ deviceId: 1 }]
		});
	});

	it('tags an empty object without a dangling comma', () => {
		expect(JSON.parse(tagFrame('{}', 'srvA'))).toEqual({ serverId: 'srvA' });
		expect(JSON.parse(tagFrame('{ }', 'srvA'))).toEqual({ serverId: 'srvA' });
	});

	it('tags an object frame that does not start at the first byte by parsing it', () => {
		const out = JSON.parse(tagFrame('  {"devices":[{"id":4}]}', 'srvA'));
		expect(out).toEqual({ serverId: 'srvA', devices: [{ id: 4 }] });
	});

	it('forwards non-object and non-JSON frames unchanged', () => {
		expect(tagFrame('[1,2]', 'srvA')).toBe('[1,2]');
		expect(tagFrame('ping', 'srvA')).toBe('ping');
	});

	it('tags the output of a non-admin filter and an admin raw frame alike', () => {
		const raw = frame({ positions: [{ deviceId: 1 }, { deviceId: 2 }] });
		const scoped = JSON.parse(tagFrame(filterFrame(raw, new Set([2]))!, 'srvA'));
		expect(scoped).toEqual({ serverId: 'srvA', positions: [{ deviceId: 2 }] });
		const admin = JSON.parse(tagFrame(filterFrame(raw, null)!, 'srvA'));
		expect(admin.serverId).toBe('srvA');
		expect(admin.positions).toHaveLength(2);
	});

	it('escapes the server id', () => {
		expect(JSON.parse(tagFrame('{}', 'a"b')).serverId).toBe('a"b');
	});
});
