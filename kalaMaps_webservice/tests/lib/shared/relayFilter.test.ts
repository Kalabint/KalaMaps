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
