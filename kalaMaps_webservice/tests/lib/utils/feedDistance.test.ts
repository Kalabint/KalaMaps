import { describe, it, expect } from 'vitest';
import { createDistanceAxis, pickSource, stepKm } from '$lib/utils/feedDistance';
import { haversineM } from '$lib/utils/flybyCorridor';

/** Due east at 47 N; 0.001 deg of longitude is ~75.9 m. */
const at = (i: number, attributes?: Record<string, unknown>) => ({
	lon: 8 + i * 0.001,
	lat: 47,
	attributes
});
const HOP_KM = haversineM(8, 47, 8.001, 47) / 1000;

describe('feedDistance', () => {
	it.each([
		['tripOdometer', { tripOdometer: 10, odometer: 99, totalDistance: 7 }],
		['odometer', { odometer: 10, totalDistance: 7 }],
		['totalDistance', { totalDistance: 10 }]
	] as const)('reads %s in metres, ahead of the lower sources', (name, attrs) => {
		const axis = createDistanceAxis();
		const bump = (i: number) =>
			Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, v + i * 100]));
		axis.push(at(0, bump(0)));
		const x = axis.push(at(1, bump(1)));
		expect(axis.source).toBe(name);
		expect(x).toBeCloseTo(0.1, 9);
	});

	it('falls back to the great-circle sum with no counter', () => {
		const axis = createDistanceAxis();
		axis.push(at(0));
		axis.push(at(1, {}));
		const x = axis.push(at(2, { other: 5 }));
		expect(axis.source).toBe('haversine');
		expect(x).toBeCloseTo(2 * HOP_KM, 6);
	});

	it('takes numeric strings and ignores junk values', () => {
		expect(pickSource({ tripOdometer: '120' })).toBe('tripOdometer');
		expect(pickSource({ tripOdometer: 'x', odometer: NaN, totalDistance: 4 })).toBe('totalDistance');
		expect(pickSource(null)).toBe('haversine');
	});

	it('continues by the great-circle step over a fix missing the value, no zero', () => {
		const axis = createDistanceAxis();
		axis.push(at(0, { tripOdometer: 0 }));
		const x1 = axis.push(at(1, { tripOdometer: 500 }));
		const x2 = axis.push(at(2, {}));
		const x3 = axis.push(at(3, { tripOdometer: 900 }));
		const x4 = axis.push(at(4, { tripOdometer: 1000 }));
		expect(x1).toBeCloseTo(0.5, 9);
		expect(x2 - x1).toBeCloseTo(HOP_KM, 6);
		// The step into and out of the hole has no pair of counters: great circle.
		expect(x3 - x2).toBeCloseTo(HOP_KM, 6);
		expect(x4 - x3).toBeCloseTo(0.1, 9);
	});

	it('rebases on a counter decrease: continuous, never decreasing', () => {
		const axis = createDistanceAxis();
		axis.push(at(0, { odometer: 50_000 }));
		const x1 = axis.push(at(1, { odometer: 50_200 }));
		const x2 = axis.push(at(2, { odometer: 0 }));
		const x3 = axis.push(at(3, { odometer: 150 }));
		expect(x2).toBeGreaterThan(x1);
		expect(x2 - x1).toBeCloseTo(HOP_KM, 6);
		expect(x3 - x2).toBeCloseTo(0.15, 9);
	});

	it('does not move when the counter stands still', () => {
		expect(stepKm({ lon: 8, lat: 47, v: 10 }, { lon: 8.0001, lat: 47, v: 10 })).toBe(0);
	});
});
