import { describe, it, expect } from 'vitest';
import { FollowEngine } from '../../../../src/lib/utils/follow/followEngine';

// 0.0001 deg of latitude is about 11 m.
const fix = (ts: number, lat: number, speed = 30) => ({ ts, lat, lng: 8, course: 90, speed });

describe('FollowEngine course', () => {
	const engine = (...fixes: ReturnType<typeof fix>[]) => {
		const e = new FollowEngine();
		fixes.forEach((f) => e.push(f));
		return e;
	};

	it('is withheld from one fix, and from scatter around a place', () => {
		expect(engine(fix(0, 47)).sampleAt(0)?.course).toBeUndefined();
		const lying = engine(fix(0, 47, 0), fix(1000, 47.00001, 0), fix(2000, 47, 5.2));
		expect(lying.sampleAt(2000)?.course).toBeUndefined();
		expect(lying.sampleAt(2000)?.speed).toBe(5.2);
	});

	it('is given once 25 m are covered', () => {
		expect(engine(fix(0, 47), fix(1000, 47.0002)).sampleAt(1000)?.course).toBeUndefined();
		expect(engine(fix(0, 47), fix(1000, 47.0003)).sampleAt(1000)?.course).toBe(90);
	});

	it('is given to a device that reports less often than every 30 s', () => {
		expect(engine(fix(0, 47), fix(60_000, 47.005)).sampleAt(55_000)?.course).toBe(90);
	});

	it('is withheld once nothing has moved for 30 s, repeats or not', () => {
		const e = engine(fix(0, 47), fix(1000, 47.0003));
		e.push(fix(40_000, 47.0003, 0));
		expect(e.sampleAt(31_000)?.course).toBe(90);
		expect(e.sampleAt(31_001)?.course).toBeUndefined();
	});
});
