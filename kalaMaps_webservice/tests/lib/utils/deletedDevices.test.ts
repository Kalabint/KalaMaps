import { describe, it, expect } from 'vitest';
import {
	canUndoMarker,
	markerLabel,
	markerStateLabel,
	type DeletedMarkerLike
} from '$lib/utils/deletedDevices';

const marker = (over: Partial<DeletedMarkerLike> = {}): DeletedMarkerLike => ({
	serverId: 'srv',
	deviceId: 7,
	uniqueId: null,
	deletedAt: '2026-12-15T10:00:00.000Z',
	deletedBy: 'u',
	purgedAt: null,
	...over
});

describe('deletedDevices', () => {
	it('a marker whose purge has not stamped yet is "Removing positions"', () => {
		expect(markerStateLabel(marker())).toBe('Removing positions');
	});

	it('a marker whose purge stamped is "Removed"', () => {
		expect(markerStateLabel(marker({ purgedAt: '2026-12-15T10:05:00.000Z' }))).toBe('Removed');
	});

	it('Undo is usable only once the purge stamped', () => {
		expect(canUndoMarker(marker())).toBe(false);
		expect(canUndoMarker(marker({ purgedAt: '2026-12-15T10:05:00.000Z' }))).toBe(true);
	});

	it('the label is the Traccar identifier when there is one, else the device number', () => {
		expect(markerLabel(marker({ uniqueId: 'car-1' }))).toBe('car-1');
		expect(markerLabel(marker())).toBe('Device #7');
	});
});