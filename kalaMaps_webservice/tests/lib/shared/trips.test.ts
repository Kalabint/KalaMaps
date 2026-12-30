import { describe, it, expect } from 'vitest';
import { driveGoesOn, STOP_S, TRIP_GAP_S } from '$lib/shared/trips';

// Fixes a minute apart on the equator; `lng` steps of 0.01 are about 1.1 km.
const way = (lngs: number[]) => lngs.map((lng, i) => ({ ts: i * 60_000, lat: 0, lng }));
const end = (fixes: { ts: number }[]) => fixes[fixes.length - 1].ts;

describe('driveGoesOn', () => {
	const driving = way([0, 0.01, 0.02, 0.03]);

	it('goes on while the car moves, through a hole in the fixes', () => {
		expect(driveGoesOn(driving, end(driving))).toBe(true);
		expect(driveGoesOn(driving, end(driving) + TRIP_GAP_S * 1000)).toBe(true);
	});

	it('is over after a silence that ends a trip', () => {
		expect(driveGoesOn(driving, end(driving) + TRIP_GAP_S * 1000 + 1)).toBe(false);
		expect(driveGoesOn([], 0)).toBe(false);
	});

	it('is over once the car has stood for STOP_S, also while it still reports', () => {
		const standing = way([0, 0.01, ...Array(STOP_S / 60 + 1).fill(0.02)]);
		expect(driveGoesOn(standing, end(standing))).toBe(false);
		expect(driveGoesOn(standing.slice(0, -2), end(standing.slice(0, -2)))).toBe(true);
	});
});
