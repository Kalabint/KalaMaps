import { describe, it, expect } from 'vitest';
import { interpolateFix, smoothedFix, type FollowFix } from '$lib/utils/follow/followEngine';

// 1 s apart, 0.001° per step: east for 10 s, then north for 10 s (corner at t = 10 s).
const corner: FollowFix[] = [];
for (let i = 0; i <= 10; i++) corner.push({ ts: i * 1000, lat: 0, lng: i * 0.001 });
for (let i = 1; i <= 10; i++) corner.push({ ts: (10 + i) * 1000, lat: i * 0.001, lng: 0.01 });

describe('smoothedFix', () => {
	it('on a straight at constant speed returns the position at ts', () => {
		const s = smoothedFix(corner, 4300, 2000)!;
		const at = interpolateFix(corner, 4300)!;
		expect(s.latitude).toBeCloseTo(at.latitude, 12);
		expect(s.longitude).toBeCloseTo(at.longitude, 12);
	});

	it('halfMs 0 is interpolateFix', () => {
		expect(smoothedFix(corner, 7250, 0)).toEqual(interpolateFix(corner, 7250));
	});

	it('at the corner it lies inside the turn by a quarter of the window', () => {
		// Window [8 s, 12 s]: mean of 2 s east leg ending at the corner and 2 s north leg
		// starting there → corner + (-0.0005 lng, +0.0005 lat).
		const s = smoothedFix(corner, 10000, 2000)!;
		expect(s.longitude).toBeCloseTo(0.01 - 0.0005, 12);
		expect(s.latitude).toBeCloseTo(0.0005, 12);
	});

	it('keeps course and speed of the playhead', () => {
		const s = smoothedFix(corner, 10000, 2000)!;
		const at = interpolateFix(corner, 10000)!;
		expect(s.course).toBe(at.course);
		expect(s.speed).toBe(at.speed);
	});

	it('past the last fix the end holds: never beyond the track', () => {
		const s = smoothedFix(corner, 20000, 2000)!;
		expect(s.longitude).toBeCloseTo(0.01, 12);
		expect(s.latitude).toBeLessThan(0.01);
		expect(s.latitude).toBeGreaterThan(0.009);
		const after = smoothedFix(corner, 60000, 2000)!;
		expect(after.latitude).toBeCloseTo(0.01, 12);
	});

	it('before the first fix the start holds', () => {
		const s = smoothedFix(corner, -5000, 2000)!;
		expect(s.latitude).toBe(0);
		expect(s.longitude).toBe(0);
	});
});
