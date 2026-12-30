import { describe, it, expect } from 'vitest';
import {
	haversineKm,
	cumulativeKm,
	kmNearScreen,
	pointAtKm,
	routeHasExtent,
	MIN_SEGMENT_M
} from '$lib/utils/routeGeometry';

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

describe('kmNearScreen: the route point under a map pointer', () => {
	// A flat screen: 1 px = 0.001 degree, y grows southwards, as on a map.
	let projected = 0;
	const view = {
		project: ([lng, lat]: [number, number]) => {
			projected++;
			return { x: (lng - 8) * 1000, y: (47.1 - lat) * 1000 };
		},
		unproject: ([x, y]: [number, number]) => ({ lng: 8 + x / 1000, lat: 47.1 - y / 1000 })
	};
	// East along 47.0 N (y = 100 px, x 0..1000 px), then north to 47.1 N (y = 0).
	const route: [number, number][] = [
		[8.0, 47.0],
		[8.5, 47.0],
		[9.0, 47.0],
		[9.0, 47.1]
	];
	const cum = cumulativeKm(route);

	it('a pointer on the line reads the km at that point', () => {
		expect(kmNearScreen(route, cum, [250, 100], 16, view)).toBeCloseTo(cum[1] / 2, 6);
		expect(kmNearScreen(route, cum, [1000, 50], 16, view)).toBeCloseTo((cum[2] + cum[3]) / 2, 6);
	});

	it('beside the line it reads the point square to it, within the threshold only', () => {
		expect(kmNearScreen(route, cum, [750, 112], 16, view)).toBeCloseTo((cum[1] + cum[2]) / 2, 6);
		expect(kmNearScreen(route, cum, [750, 117], 16, view)).toBeNull();
	});

	it('past an end it reads the end while the end is within the threshold', () => {
		expect(kmNearScreen(route, cum, [-10, 100], 16, view)).toBe(0);
		expect(kmNearScreen(route, cum, [-20, 100], 16, view)).toBeNull();
	});

	it('at a corner the nearer leg wins', () => {
		// 4 px west of the north leg, 10 px north of the east leg.
		expect(kmNearScreen(route, cum, [996, 90], 16, view)).toBeCloseTo(
			cum[2] + (cum[3] - cum[2]) * 0.1,
			6
		);
	});

	it('a segment with both ends outside the pointer box still counts', () => {
		const long: [number, number][] = [
			[8.0, 47.0],
			[9.0, 47.0]
		];
		const c = cumulativeKm(long);
		expect(kmNearScreen(long, c, [500, 105], 16, view)).toBeCloseTo(c[1] / 2, 6);
	});

	it('projects only the segments near the pointer', () => {
		projected = 0;
		kmNearScreen(route, cum, [250, 100], 16, view);
		expect(projected).toBe(2);
	});

	it('under two vertices there is no line', () => {
		expect(kmNearScreen([[8, 47]], new Float64Array(1), [0, 100], 16, view)).toBeNull();
	});
});

describe('routeHasExtent', () => {
	const p: [number, number] = [8.0, 47.0];
	// ~111.2 km per degree of latitude
	const north = (m: number): [number, number] => [8.0, 47.0 + m / 111_195];
	it('is false for empty, one point and identical points', () => {
		expect(routeHasExtent([])).toBe(false);
		expect(routeHasExtent([p])).toBe(false);
		expect(routeHasExtent([p, p])).toBe(false);
		expect(routeHasExtent([p, [...p], p])).toBe(false);
	});
	it('sits on the server minimum segment', () => {
		expect(MIN_SEGMENT_M).toBe(0.1);
		expect(routeHasExtent([p, north(0.09)])).toBe(false);
		expect(routeHasExtent([p, north(0.11)])).toBe(true);
	});
	it('is true when any later segment has extent', () => {
		expect(routeHasExtent([p, p, north(5)])).toBe(true);
	});
});
