import { describe, it, expect } from 'vitest';
import { avgKmh, dayGroups, shiftDay, type Drive } from '$lib/components/insights/DriveList.svelte';

const drive = (day: string, startedAt: number, distanceM: number, durationS: number): Drive => ({
	day,
	startedAt,
	endedAt: startedAt + durationS * 1000,
	durationS,
	distanceM,
	maxKmh: 0,
	cut: false
});

describe('shiftDay: a day label moved by whole days', () => {
	it('crosses month and year ends', () => {
		expect(shiftDay('2026-02-28', 1)).toBe('2026-03-01');
		expect(shiftDay('2026-01-01', -1)).toBe('2025-12-31');
		expect(shiftDay('2026-11-15', 1 - 7)).toBe('2026-11-09');
	});

	it('is label arithmetic: a DST change does not move it off a day', () => {
		expect(shiftDay('2026-03-29', 1)).toBe('2026-03-30');
		expect(shiftDay('2026-10-26', -1)).toBe('2026-10-25');
	});
});

describe('dayGroups: consecutive drives of a day', () => {
	it('groups runs of one day in list order and sums them', () => {
		const list = [
			drive('2026-11-15', 3, 1000, 60),
			drive('2026-11-15', 2, 500, 30),
			drive('2026-11-14', 1, 2000, 120)
		];
		const g = dayGroups(list);
		expect(g.map((x) => [x.day, x.drives.length, x.m, x.s])).toEqual([
			['2026-11-15', 2, 1500, 90],
			['2026-11-14', 1, 2000, 120]
		]);
	});

	it('an empty list has no groups', () => {
		expect(dayGroups([])).toEqual([]);
	});
});

describe('avgKmh: distance over duration', () => {
	it('rounds to whole km/h', () => {
		expect(avgKmh(drive('2026-11-15', 0, 10_000, 600))).toBe(60);
		expect(avgKmh(drive('2026-11-15', 0, 1_000, 7))).toBe(514);
	});

	it('is null, not zero, for a drive with no duration', () => {
		expect(avgKmh(drive('2026-11-15', 0, 100, 0))).toBeNull();
	});
});
