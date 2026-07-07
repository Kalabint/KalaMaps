import { describe, it, expect } from 'vitest';
import { filterFrame } from '$lib/shared/relayFilter';

// The relay authenticates upstream with a shared service token, so the raw feed
// carries EVERY device on the server. filterFrame is the boundary that strips a
// viewer down to their km_device_access set — these pin that it never leaks.

const frame = (o: unknown) => JSON.stringify(o);

describe('filterFrame', () => {
	it('passes the raw frame through unchanged for admins (allowed = null)', () => {
		const raw = frame({ positions: [{ deviceId: 1 }, { deviceId: 999 }] });
		expect(filterFrame(raw, null)).toBe(raw);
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
});
