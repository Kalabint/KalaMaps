import { describe, it, expect } from 'vitest';
import { fleetFigures, fleetLoadWanted, openingDay } from '$lib/utils/pulseWindow';

const days = ['2026-09-25', '2026-09-26', '2026-09-27'];
const all = new Set(['s:1', 's:2']);

describe('fleetFigures', () => {
	it('keeps every selectable device, moved or not', () => {
		const f = fleetFigures(
			[
				{ key: 's:1', byDay: [] },
				{ key: 's:2', byDay: [{ day: '2026-09-26', distanceM: 5000 }] }
			],
			days,
			'2026-09-27',
			all
		);
		expect(f.map((x) => x.key)).toEqual(['s:1', 's:2']);
		expect(f[0]).toMatchObject({ km: 0, todayKm: 0, spark: [0, 0, 0] });
	});

	it('sums the spark, today included, and reports today on its own', () => {
		const [f] = fleetFigures(
			[
				{
					key: 's:1',
					byDay: [
						{ day: '2026-09-25', distanceM: 1200 },
						{ day: '2026-09-27', distanceM: 800 }
					]
				}
			],
			days,
			'2026-09-27',
			all
		);
		expect(f.spark).toEqual([1200, 0, 800]);
		expect(f.km).toBeCloseTo(2);
		expect(f.todayKm).toBeCloseTo(0.8);
	});

	it('drops a device the picker does not offer (disabled devices still return rows)', () => {
		const f = fleetFigures(
			[
				{ key: 's:1', byDay: [] },
				{ key: 's:21', byDay: [{ day: '2026-09-25', distanceM: 100 }] }
			],
			days,
			null,
			new Set(['s:1'])
		);
		expect(f.map((x) => x.key)).toEqual(['s:1']);
	});
});

describe('fleetLoadWanted', () => {
	it('skips the fleet read on a Device tab load with a device selected', () => {
		expect(fleetLoadWanted('s:1', false, false)).toBe(false);
	});

	it('reads it while no device is selected, on either tab: the default pick needs it', () => {
		expect(fleetLoadWanted(null, false, false)).toBe(true);
		expect(fleetLoadWanted(null, true, false)).toBe(true);
	});

	it('reads it when the All devices tab opens and it has not been read', () => {
		expect(fleetLoadWanted('s:1', true, false)).toBe(true);
	});

	it('never reads it a second time once it has landed', () => {
		expect(fleetLoadWanted('s:1', true, true)).toBe(false);
		expect(fleetLoadWanted(null, false, true)).toBe(false);
	});
});

describe('openingDay', () => {
	const now = Date.parse('2026-09-27T12:00:00Z');
	const hoursAgo = (h: number) => now - h * 3_600_000;
	const byDay = [{ day: '2026-09-24' }, { day: '2026-09-25' }];

	it('is today for a device heard within a day, rows today or not', () => {
		expect(openingDay(byDay, '2026-09-27', hoursAgo(20), now)).toBe('2026-09-27');
	});

	it('is the last day with data for a silent device', () => {
		expect(openingDay(byDay, '2026-09-27', hoursAgo(48), now)).toBe('2026-09-25');
	});

	it('names no day when the window holds none', () => {
		expect(openingDay([], '2026-09-27', null, now)).toBeNull();
	});
});
