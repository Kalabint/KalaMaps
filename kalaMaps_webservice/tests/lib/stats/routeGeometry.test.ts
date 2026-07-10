import { describe, it, expect } from 'vitest';
import { haversineKm, cumulativeKm, pointAtKm } from '$lib/utils/routeGeometry';

describe('routeGeometry', () => {
	const line: [number, number][] = [
		[8.0, 47.0],
		[8.5, 47.0],
		[9.0, 47.0]
	];
	const cum = cumulativeKm(line);

	it('cumulativeKm is monotone and starts at 0', () => {
		expect(cum[0]).toBe(0);
		expect(cum[1]).toBeGreaterThan(0);
		expect(cum[2]).toBeCloseTo(2 * cum[1], 6);
	});

	it('haversine matches the ~76 km of 1 degree lon at 47N', () => {
		expect(haversineKm([8, 47], [9, 47])).toBeGreaterThan(74);
		expect(haversineKm([8, 47], [9, 47])).toBeLessThan(78);
	});

	it('pointAtKm interpolates between vertices', () => {
		const mid = pointAtKm(line, cum, cum[2] / 2);
		expect(mid[0]).toBeCloseTo(8.5, 3);
		expect(mid[1]).toBeCloseTo(47.0, 6);
	});

	it('pointAtKm clamps below 0 and past the end', () => {
		expect(pointAtKm(line, cum, -5)).toEqual(line[0]);
		expect(pointAtKm(line, cum, cum[2] + 5)).toEqual(line[2]);
	});
});
