import { describe, it, expect, afterEach } from 'vitest';
import {
	DEFAULT_DRIVE_RULES,
	driveGoesOn,
	droveOn,
	setDriveRules,
	STOP_S,
	TRIP_GAP_S
} from '$lib/shared/trips';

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

describe('setDriveRules', () => {
	afterEach(() => setDriveRules(DEFAULT_DRIVE_RULES));

	it('is what everything reads from then on', () => {
		const driving = way([0, 0.01, 0.02, 0.03]);
		setDriveRules({ tripGapS: 300, minTripM: 200, stopS: 300 });
		expect([TRIP_GAP_S, droveOn(300), droveOn(301)]).toEqual([300, true, false]);
		expect(driveGoesOn(driving, end(driving) + 301_000)).toBe(false);
	});

	it('takes a car farther than the least trip from where it is for driving', () => {
		const short = way([0, 0.001, 0.002, 0.003, 0.003, 0.003, 0.003, 0.003, 0.003]);
		expect(driveGoesOn(short, end(short))).toBe(false);
		setDriveRules({ tripGapS: 900, minTripM: 50, stopS: 600 });
		expect(driveGoesOn(short, end(short))).toBe(true);
	});

	it('never lets a stand be longer than the silence that ends a trip', () => {
		setDriveRules({ tripGapS: 300, minTripM: 200, stopS: 1200 });
		expect(STOP_S).toBe(300);
	});
});
