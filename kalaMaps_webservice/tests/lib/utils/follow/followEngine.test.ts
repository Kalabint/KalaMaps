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

describe('FollowEngine pairs', () => {
	const M = 1 / 111_195; // degrees of latitude per metre
	const V = 13; // m/s driven
	const at = (ts: number, m: number) => fix(ts, 47 + m * M, V * 3.6);
	/** A fix a second; every `every`th second the next place comes 20 ms after the regular one. */
	const drive = (s: number, every: number) =>
		Array.from({ length: s }, (_, i) => {
			const regular = at(i * 1000, V * i);
			// The pair: 13 m in 20 ms, and the regular fix after it stands at that place.
			if (i % every !== every - 1) return [i > 0 && i % every === 0 ? at(i * 1000, V * i) : regular];
			return [regular, at(i * 1000 + 20, V * (i + 1))];
		}).flat();

	/** km/h on screen per half second, the fixes delivered every `batchMs`. */
	function played(fixes: ReturnType<typeof at>[], batchMs: number, from: number, to: number) {
		const e = new FollowEngine();
		const lats: number[] = [];
		let sent = 0;
		for (let now = 0; now <= to; now += 20) {
			if (now % batchMs === 0) {
				const due = fixes.slice(sent).filter((f) => f.ts <= now);
				sent += due.length;
				if (due.length) e.push(due, now + 100);
			}
			const step = e.step(now + 100);
			if (step && now >= from && now % 500 === 0) lats.push(step.sample.latitude);
		}
		return lats.slice(1).map((lat, i) => (((lat - lats[i]) / M) / 0.5) * 3.6);
	}

	it.each([
		['one at a time', 1000],
		['in batches of 5 s', 5000]
	])('are driven evenly, %s', (_, batchMs) => {
		for (const every of [3, 7]) {
			const kmh = played(drive(90, every), batchMs, 30_000, 80_000);
			expect(kmh.length).toBeGreaterThan(90);
			expect(Math.min(...kmh)).toBeGreaterThan(V * 3.6 * 0.75);
			expect(Math.max(...kmh)).toBeLessThan(V * 3.6 * 1.25);
		}
	});

	const fed = (...fixes: ReturnType<typeof at>[]) => {
		const e = new FollowEngine();
		for (const f of fixes) e.push(f, f.ts);
		return e;
	};
	const metres = (e: FollowEngine, ts: number) => (e.sampleAt(ts)!.latitude - 47) / M;
	const steady = [0, 1, 2, 3].map((s) => at(s * 1000, V * s));

	it('end the way at the second place while nothing follows', () => {
		const e = fed(...steady, at(3020, 52));
		expect(metres(e, 9000)).toBeCloseTo(52, 3);
	});

	it('are not jumped through where the next fix is late', () => {
		const e = fed(...steady);
		const lats: number[] = [];
		for (let now = 3000; now <= 9000; now += 20) {
			if (now === 3300) e.push([at(3000, 39), at(3020, 52)], now);
			// Late by 2 s, and somewhere else than the pair said.
			if (now === 6000) e.push(at(4000, 60), now);
			lats.push(e.step(now)!.sample.latitude);
		}
		const steps = lats.slice(1).map((lat, i) => Math.abs(lat - lats[i]) / M);
		expect(Math.max(...steps)).toBeLessThan(1);
		expect((lats.at(-1)! - 47) / M).toBeCloseTo(60, 3);
	});

	it('keep the second place where the vehicle then stands', () => {
		const e = fed(...steady, at(3020, 52), at(60_000, 52));
		expect(metres(e, 4000)).toBeCloseTo(52, 3);
		expect(metres(e, 30_000)).toBeCloseTo(52, 3);
	});

	it('keep every fix of a feed at 10 a second', () => {
		// Each second fix is a metre off the straight line.
		const fixes = Array.from({ length: 50 }, (_, i) => at(i * 100, i + (i % 2)));
		const e = fed(...fixes);
		for (const f of fixes.slice(10)) expect(metres(e, f.ts)).toBeCloseTo((f.lat - 47) / M, 3);
	});

	it('keep every fix of a second apart after a long stand', () => {
		const still = [0, 1, 2, 3, 4, 5].map((i) => at(i * 300_000, 0));
		const moving = [1, 2, 3, 4].map((i) => at(1_500_000 + i * 1500, 20 * i + (i % 2) * 5));
		const e = fed(...still, ...moving);
		for (const f of moving) expect(metres(e, f.ts)).toBeCloseTo((f.lat - 47) / M, 3);
	});
});
