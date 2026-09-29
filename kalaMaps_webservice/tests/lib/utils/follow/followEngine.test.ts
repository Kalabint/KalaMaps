import { describe, it, expect } from 'vitest';
import { interpolateFix, splineFix, type FollowFix } from '$lib/utils/follow/followEngine';

// 1 s apart on the equator, 0.001° per step: east for 10 s, then north for 10 s.
const corner: FollowFix[] = [];
for (let i = 0; i <= 10; i++) corner.push({ ts: i * 1000, lat: 0, lng: i * 0.001 });
for (let i = 1; i <= 10; i++) corner.push({ ts: (10 + i) * 1000, lat: i * 0.001, lng: 0.01 });

const at = (f: FollowFix[], ts: number) => {
	const s = splineFix(f, ts)!;
	return [s.longitude, s.latitude];
};

describe('splineFix', () => {
	it('passes through every fix at its timestamp', () => {
		for (const f of corner.slice(1, -1)) {
			expect(at(corner, f.ts)[0]).toBeCloseTo(f.lng, 12);
			expect(at(corner, f.ts)[1]).toBeCloseTo(f.lat, 12);
		}
	});

	it('on a straight at constant speed equals linear interpolation', () => {
		const lin = interpolateFix(corner, 4300)!;
		expect(at(corner, 4300)[0]).toBeCloseTo(lin.longitude, 12);
		expect(at(corner, 4300)[1]).toBeCloseTo(lin.latitude, 12);
	});

	it('velocity is continuous through a corner fix', () => {
		const e = 1;
		const vIn = (at(corner, 10000)[0] - at(corner, 10000 - e)[0]) / e;
		const vOut = (at(corner, 10000 + e)[0] - at(corner, 10000)[0]) / e;
		expect(Math.abs(vIn - vOut)).toBeLessThan(1e-8);
	});

	it('before a corner fix the curve swings slightly outside, near the chord', () => {
		const [lng, lat] = at(corner, 9500);
		expect(lat).toBeLessThanOrEqual(0);
		expect(lat).toBeGreaterThan(-0.0002);
		expect(lng).toBeLessThanOrEqual(0.01);
	});

	it('does not pass a stop: the approach ends at zero speed on the stop fix', () => {
		const stop: FollowFix[] = [
			{ ts: 0, lat: 0, lng: 0 },
			{ ts: 1000, lat: 0, lng: 0.001 },
			{ ts: 2000, lat: 0, lng: 0.002 },
			{ ts: 3000, lat: 0, lng: 0.002 },
			{ ts: 4000, lat: 0, lng: 0.002 }
		];
		for (let ts = 1000; ts <= 3000; ts += 50) expect(at(stop, ts)[0]).toBeLessThanOrEqual(0.002 + 1e-12);
		expect(at(stop, 2000)[0] - at(stop, 1999)[0]).toBeLessThan(1e-8);
	});

	it('course is the direction of motion, not the fix course', () => {
		const reversed = corner.map((f) => ({ ...f, course: 270 }));
		expect(splineFix(reversed, 4300)!.course).toBeCloseTo(90, 6);
		expect(splineFix(reversed, 15300)!.course).toBeCloseTo(0, 6);
		expect(splineFix(reversed, 10000)!.course).toBeCloseTo(45, 6);
	});

	it('at rest the fix course holds', () => {
		const still: FollowFix[] = [0, 1000, 2000, 3000].map((ts) => ({ ts, lat: 0, lng: 0, course: 123 }));
		expect(splineFix(still, 1500)!.course).toBe(123);
	});

	it('outside the track the ends hold', () => {
		expect(at(corner, -5000)).toEqual([0, 0]);
		expect(at(corner, 60000)).toEqual([0.01, 0.01]);
	});
});
