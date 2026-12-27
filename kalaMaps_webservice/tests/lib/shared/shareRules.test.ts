import { describe, expect, it } from 'vitest';
import {
	areaOf,
	HIDDEN_M,
	isLiveWindow,
	parseShows
} from '../../../src/lib/shared/shareRules';
import { metresBetween } from '../../../src/lib/picture/track';

const T0 = Date.parse('2025-03-01T10:00:00Z');

describe('the area a hidden spot takes with it', () => {
	/** Repeatable numbers in [0, 1). */
	const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

	it.each([
		['mid latitudes', -60, 60, -170, 170],
		['high latitudes', 75, 89, -170, 170],
		['the far south', -89, -75, -170, 170],
		['either side of the date line', -70, 70, 179.99, 180.01]
	])('keeps %s spots that far from its edge', (_, south, north, west, east) => {
		const next = random(7);
		for (let i = 0; i < 2000; i++) {
			const lat = south + next() * (north - south);
			const lng = ((west + next() * (east - west) + 540) % 360) - 180;
			const area = areaOf({ lat, lng });
			expect(metresBetween({ lat, lng }, area) + HIDDEN_M).toBeLessThanOrEqual(area.m);
		}
	});

	it('is the same for every spot of a square, so it says no more than the square', () => {
		const area = areaOf({ lat: 10, lng: 20 });
		// Just short of 100 m from the middle each way.
		const dLat = 99 / 111_195;
		const dLng = dLat / Math.cos((area.lat * Math.PI) / 180);
		for (const north of [-1, -0.5, 0, 0.5, 1])
			for (const east of [-1, -0.5, 0, 0.5, 1])
				expect(areaOf({ lat: area.lat + north * dLat, lng: area.lng + east * dLng })).toEqual(area);
		expect(areaOf({ lat: area.lat + 2 * dLat, lng: area.lng })).not.toEqual(area);
	});
});

describe('parseShows', () => {
	it('gives a link made without switches what it has always shown', () => {
		expect(parseShows(null)).toEqual({ name: false, speed: true, ends: true, to: null });
	});

	it('keeps what was switched off', () => {
		expect(parseShows({ name: true, speed: false, ends: false, to: 4 })).toEqual({
			name: true,
			speed: false,
			ends: false,
			to: 4
		});
	});
});

describe('isLiveWindow', () => {
	it('is live without an end or before it', () => {
		expect(isLiveWindow(null, T0)).toBe(true);
		expect(isLiveWindow(new Date(T0 + 1), T0)).toBe(true);
		expect(isLiveWindow(new Date(T0), T0)).toBe(false);
	});
});
