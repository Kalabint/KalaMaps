import { describe, it, expect } from 'vitest';
import { latLngToCell } from 'h3-js';
import {
	bearingDeg,
	dirResolution,
	windrosePetals,
	petalPath,
	fmtDwell,
	WINDROSE_SPEED_CMAX,
	type DirBin
} from '$lib/components/insights/cellInspector';
import { turboHex } from '$lib/utils/colormap';

describe('bearingDeg', () => {
	it('gives compass quadrants', () => {
		expect(bearingDeg(0, 0, 1, 0)).toBeCloseTo(0, 6); // due north
		expect(bearingDeg(0, 0, 0, 1)).toBeCloseTo(90, 6); // due east
		expect(bearingDeg(0, 0, -1, 0)).toBeCloseTo(180, 6);
		expect(bearingDeg(0, 0, 0, -1)).toBeCloseTo(270, 6);
	});
});

describe('dirResolution', () => {
	it('is 10/12 where direction rollups exist, null elsewhere', () => {
		expect(dirResolution(latLngToCell(47.37, 8.54, 10))).toBe(10);
		expect(dirResolution(latLngToCell(47.37, 8.54, 12))).toBe(12);
		expect(dirResolution(latLngToCell(47.37, 8.54, 8))).toBeNull();
		expect(dirResolution(latLngToCell(47.37, 8.54, 6))).toBeNull();
	});
});

describe('windrosePetals', () => {
	// bins as the API gives them: each with its centre, start and width, uneven like the geometry
	const bin = (
		direction_bin: number,
		t: number,
		mean_speed: number | null,
		lo = 0,
		width = 30
	): DirBin => ({ direction_bin, n: 1, t, mean_speed, centre: lo + width / 2, lo, width });

	it('draws each petal over its bin, across north too', () => {
		const petals = windrosePetals([bin(4, 100, 50, 28.4, 29.1), bin(3, 100, 50, 343.5, 31.0)]);
		expect(petals[0].startAngle).toBeCloseTo(28.4, 6);
		expect(petals[0].endAngle).toBeCloseTo(57.5, 6);
		expect(petals[1].startAngle).toBeCloseTo(343.5, 6);
		expect(petals[1].endAngle).toBeCloseTo(14.5, 6);
	});

	it('shows dwell per degree: the same dwell in a wider bin gives a smaller petal', () => {
		const petals = windrosePetals([bin(0, 100, 50, 0, 25), bin(1, 100, 50, 25, 33)]);
		expect(petals[0].radius).toBeCloseTo(1, 6);
		expect(petals[1].radius).toBeCloseTo(Math.sqrt(25 / 33), 6);
	});

	it('area stays proportional to dwell (sqrt radii)', () => {
		const petals = windrosePetals([bin(0, 25, 50), bin(6, 100, 50, 180)]);
		expect(petals[0].radius).toBeCloseTo(0.5, 6); // sqrt(25/100)
		expect(petals[1].radius).toBeCloseTo(1, 6);
	});

	it('colors by mean speed on the fixed cap, transparent when null', () => {
		const petals = windrosePetals([
			bin(0, 10, WINDROSE_SPEED_CMAX / 2),
			bin(1, 10, null, 30),
			bin(2, 10, 999, 60)
		]);
		expect(petals[0].color).toBe(turboHex(0.5));
		expect(petals[1].color).toBe('transparent');
		expect(petals[2].color).toBe(turboHex(1));
	});

	it('zero dwell renders no petal', () => {
		const petals = windrosePetals([bin(0, 0, 50), bin(1, 10, 50, 30)]);
		expect(petals[0].radius).toBe(0);
		expect(petals[1].radius).toBe(1);
	});
});

describe('petalPath', () => {
	it('emits a closed annular wedge in compass orientation', () => {
		const d = petalPath(0, 0, 5, 10, 0, 90);
		const nums = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
		// M at outer radius, due north: (0, -10)
		expect(nums[0]).toBeCloseTo(0, 2);
		expect(nums[1]).toBeCloseTo(-10, 2);
		expect(d.startsWith('M ')).toBe(true);
		expect(d.endsWith('Z')).toBe(true);
		expect((d.match(/A /g) ?? []).length).toBe(2);
	});
});

describe('fmtDwell', () => {
	it('formats across the ladder', () => {
		expect(fmtDwell(null)).toBe('—');
		expect(fmtDwell(45)).toBe('45s');
		expect(fmtDwell(300)).toBe('5min');
		expect(fmtDwell(7200)).toBe('2.0h');
		expect(fmtDwell(40_000)).toBe('11h');
	});
});
