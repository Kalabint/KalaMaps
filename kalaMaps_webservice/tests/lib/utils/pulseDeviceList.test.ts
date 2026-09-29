import { describe, it, expect } from 'vitest';
import { fleetFigures } from '$lib/utils/pulseWindow';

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
