import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import {
	analysisCursor,
	driveCursor,
	releaseCursor,
	kmAtTs,
	tsAtKm,
	firstTsAtKm
} from '$lib/stores/analysisCursor';

const TL = [
	{ ts: 1000, km: 0 },
	{ ts: 2000, km: 1 },
	{ ts: 4000, km: 2 }
];

describe('kmAtTs', () => {
	it('interpolates between the two fixes the time falls between', () => {
		expect(kmAtTs(TL, 1500)).toBeCloseTo(0.5, 10);
		expect(kmAtTs(TL, 3000)).toBeCloseTo(1.5, 10);
	});

	it('lands exactly on a fix', () => {
		expect(kmAtTs(TL, 2000)).toBe(1);
	});

	it('clamps to the ends rather than extrapolating', () => {
		expect(kmAtTs(TL, 0)).toBe(0);
		expect(kmAtTs(TL, 9_999_999)).toBe(2);
	});

	it('is null on an empty timeline', () => {
		expect(kmAtTs([], 1500)).toBeNull();
	});

	it('handles two fixes sharing a timestamp', () => {
		expect(kmAtTs([{ ts: 5, km: 3 }, { ts: 5, km: 4 }], 5)).toBe(3);
	});
});

describe('tsAtKm', () => {
	it('inverts kmAtTs, linear between fixes, clamped', () => {
		expect(tsAtKm(TL, 0.5)).toBe(1500);
		expect(tsAtKm(TL, 1.5)).toBe(3000);
		expect(tsAtKm(TL, -1)).toBe(1000);
		expect(tsAtKm(TL, 9)).toBe(4000);
		expect(tsAtKm([], 1)).toBeNull();
		for (const ts of [1200, 2500, 3900]) expect(tsAtKm(TL, kmAtTs(TL, ts)!)).toBeCloseTo(ts);
	});
});

describe('analysisCursor', () => {
	it('carries the device with the time, and releases to null', () => {
		driveCursor(41, 1700000000000);
		expect(get(analysisCursor)).toEqual({ deviceId: 41, ts: 1700000000000 });
		releaseCursor();
		expect(get(analysisCursor)).toBeNull();
	});
});

describe('firstTsAtKm: the clock under a km', () => {
	// Stands at km 1 from 2000 to 5000: one distance over several fixes.
	const stop = [
		{ ts: 1000, km: 0 },
		{ ts: 2000, km: 1 },
		{ ts: 3000, km: 1 },
		{ ts: 5000, km: 1 },
		{ ts: 6000, km: 2 }
	];

	it('gives the first passing where the drive stood', () => {
		expect(firstTsAtKm(stop, 1)).toBe(2000);
		expect(tsAtKm(stop, 1)).toBe(5000);
	});

	it('interpolates on either side of the stop', () => {
		expect(firstTsAtKm(stop, 0.5)).toBe(1500);
		expect(firstTsAtKm(stop, 1.5)).toBe(5500);
	});

	it('clamps to the ends, the far one at its arrival, and is null without fixes', () => {
		expect(firstTsAtKm(stop, -1)).toBe(1000);
		expect(firstTsAtKm(stop, 9)).toBe(6000);
		expect(firstTsAtKm([...stop, { ts: 8000, km: 2 }], 9)).toBe(6000);
		expect(firstTsAtKm([], 1)).toBeNull();
	});
});
