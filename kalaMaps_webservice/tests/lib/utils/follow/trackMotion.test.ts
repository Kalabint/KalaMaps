import { describe, it, expect } from 'vitest';
import { trackPoint, trackSample } from '$lib/utils/follow/trackMotion';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

// A track running east along the equator: metres of line are metres of longitude.
const M = 111_195;
const T0 = 1_700_000_000_000;
const fix = (s: number, x: number, speed: number, course = 0): TrackPoint => ({
	ts: T0 + Math.round(s * 1000),
	lat: 0,
	lng: x / M,
	speed,
	course,
	alt: 0
});
/** Metres east at s seconds after T0. */
const x = (f: TrackPoint[], s: number) => trackSample(f, T0 + s * 1000)!.longitude * M;

/** Largest and smallest step in metres between samples `dt` seconds apart. */
function steps(f: TrackPoint[], from: number, to: number, dt = 0.016) {
	let min = Infinity,
		max = -Infinity;
	for (let s = from; s + dt <= to; s += dt) {
		const d = x(f, s + dt) - x(f, s);
		min = Math.min(min, d);
		max = Math.max(max, d);
	}
	return { min, max };
}

// 10 m/s, each recorded place up to 0.4 s of driving off its time stamp.
const jittered = Array.from({ length: 121 }, (_, i) =>
	fix(i, 10 * i + [0, 4, -3, 2, -4, 3, -2][i % 7], 36)
);

describe('trackMotion', () => {
	it('keeps the reported pace where the places do not fit their time stamps', () => {
		// 160 ms at 10 m/s is 1.6 m; place to place by time runs at 3 to 17 m/s.
		const { min, max } = steps(jittered, 10, 110, 0.16);
		expect(min).toBeGreaterThan(1.6 * 0.8);
		expect(max).toBeLessThan(1.6 * 1.2);
		for (let s = 10; s < 110; s += 1) expect(Math.abs(x(jittered, s) - 10 * s)).toBeLessThan(5);
	});

	it('runs monotone and without a step across the seams of its cache', () => {
		const f = Array.from({ length: 301 }, (_, i) =>
			fix(i, 10 * i + [0, 4, -5, 3, -4, 5, -3][i % 7], 36)
		);
		const { min, max } = steps(f, 1, 299);
		expect(min).toBeGreaterThanOrEqual(0);
		expect(max).toBeLessThan(0.25);
	});

	it('does not depend on what was asked before', () => {
		const late = x(jittered, 90.3);
		x(jittered, 2);
		expect(x(jittered, 90.3)).toBeCloseTo(late, 9);
		// A copy cut short far ahead of the asked time gives the same place.
		expect(x(jittered.slice(0, 115), 20.7)).toBeCloseTo(x(jittered, 20.7), 6);
	});

	it('stands through a stop and meets it without a step', () => {
		const f: TrackPoint[] = [];
		for (let i = 0; i <= 20; i++) f.push(fix(i, 10 * i, i < 20 ? 36 : 0, 90));
		for (let i = 21; i <= 40; i++) f.push(fix(i, 200, 0, 123));
		for (let i = 41; i <= 60; i++) f.push(fix(i, 200 + 10 * (i - 40), 36, 90));
		for (let s = 20; s <= 40; s += 0.7) expect(x(f, s)).toBeCloseTo(200, 6);
		expect(trackSample(f, T0 + 30_000)).toMatchObject({ speed: 0, course: 123 });
		const { min, max } = steps(f, 0, 60);
		expect(min).toBeGreaterThanOrEqual(0);
		expect(max).toBeLessThan(0.3);
	});

	it('goes straight in time across a gap over 8 s', () => {
		const f: TrackPoint[] = [];
		for (let i = 0; i <= 20; i++) f.push(fix(i, 10 * i + (i % 2) * 3, 36));
		for (let i = 0; i <= 20; i++) f.push(fix(80 + i, 1400 + 10 * i + (i % 2) * 3, 36));
		expect(x(f, 50)).toBeCloseTo((200 + 1400) / 2, 6);
		expect(Math.abs(x(f, 20.001) - x(f, 19.999))).toBeLessThan(0.1);
		expect(Math.abs(x(f, 80.001) - x(f, 79.999))).toBeLessThan(0.1);
	});

	it('moves straight in time where no speed is sent', () => {
		const f = Array.from({ length: 30 }, (_, i) => fix(i, 8 * i + (i % 3), 0, 77));
		expect(x(f, 10.5)).toBeCloseTo((f[10].lng * M + f[11].lng * M) / 2, 6);
		expect(trackSample(f, T0 + 10_500)!.speed).toBe(0);
	});

	it('moves straight in time where the speeds cannot explain the way', () => {
		const f = Array.from({ length: 30 }, (_, i) => fix(i, 100 * i, 2));
		expect(x(f, 10.5)).toBeCloseTo(1050, 6);
	});

	it('takes records 10 ms apart as one', () => {
		const f: TrackPoint[] = [];
		for (let i = 0; i <= 60; i++) {
			f.push(fix(i, 10 * i, 36));
			f.push(fix(i + 0.01, 10 * i + 8, 36));
		}
		const { min, max } = steps(f, 10, 50, 0.16);
		expect(min).toBeGreaterThan(1.6 * 0.9);
		expect(max).toBeLessThan(1.6 * 1.1);
	});

	it('holds the end points outside the track and arrives at them', () => {
		expect(x(jittered, -5)).toBeCloseTo(0, 6);
		expect(x(jittered, 500)).toBeCloseTo(jittered[120].lng * M, 6);
		expect(x(jittered, 119.999)).toBeCloseTo(jittered[120].lng * M, 1);
		expect(x(jittered, 0.001)).toBeCloseTo(0, 1);
		expect(trackSample([], T0)).toBeNull();
		expect(trackPoint([], T0)).toBeNull();
		expect(x([fix(0, 5, 0)], 3)).toBeCloseTo(5, 6);
	});

	it('meets the end points without a step where the last records are doubled', () => {
		const f = [fix(0, 0, 36), fix(0.01, 8, 36), fix(1, 14, 36), fix(2, 24, 36), fix(2.01, 32, 36)];
		expect(x(f, 0.001)).toBeCloseTo(0, 1);
		expect(x(f, 2.009)).toBeCloseTo(32, 1);
	});

	it('heads along the line while moving', () => {
		expect(trackSample(jittered, T0 + 50_500)!.course).toBeCloseTo(90, 6);
	});

	it('gives the marker the camera target, altitude blended by time', () => {
		const f = jittered.map((p, i) => ({ ...p, alt: i }));
		const p = trackPoint(f, T0 + 50_500)!;
		const s = trackSample(f, T0 + 50_500)!;
		expect([p.lat, p.lng, p.speed]).toEqual([s.latitude, s.longitude, s.speed]);
		expect(p.alt).toBeCloseTo(50.5, 9);
	});

	it('names the fix behind the marker along the line, not the one by time', () => {
		let before = 0;
		let offTime = 0;
		for (let s = 0; s <= 120; s += 0.05) {
			const p = trackPoint(jittered, T0 + s * 1000)!;
			const next = jittered[p.passed + 1];
			expect(p.lng).toBeGreaterThanOrEqual(jittered[p.passed].lng - 1e-12);
			if (next) expect(p.lng).toBeLessThanOrEqual(next.lng + 1e-12);
			expect(p.passed).toBeGreaterThanOrEqual(before);
			before = p.passed;
			if (p.passed !== Math.min(120, Math.floor(s))) offTime++;
		}
		expect(offTime).toBeGreaterThan(0);
		expect(before).toBe(120);
	});

	it('counts records that stand for one place as passed together', () => {
		const f = [fix(0, 0, 36), fix(1, 10, 36), fix(1.01, 10, 36), fix(2, 20, 36), fix(3, 30, 36)];
		expect(trackPoint(f, T0 + 1500)!.passed).toBe(2);
	});
});
