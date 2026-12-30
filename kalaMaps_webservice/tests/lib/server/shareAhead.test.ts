import { describe, expect, it } from 'vitest';
import { arrival, middleWay, onwardTo, paced, paceOf } from '../../../src/lib/server/shareAhead';
import type { PassTrack } from '../../../src/lib/server/storage/passes';

// Invented: the spot is at (20, 10), the place 2 km north of it.
const PLACE = { lat: 10.018, lon: 20, radiusM: 100 };

/** A drive past the spot; `steps` are [degrees north, seconds after the pass]. */
const track = (steps: [number, number][]): PassTrack => ({
	serverId: 's',
	deviceId: 1,
	first: 0,
	last: 0,
	fixes: new Float64Array(steps.flatMap(([north, t]) => [20, 10 + north, t]))
});
const straight = (s: number) =>
	track([
		[-0.003, -30],
		[0.003, s / 6],
		[0.009, s / 2],
		[0.015, (s * 5) / 6],
		[0.018, s],
		[0.024, s + 100]
	]);

describe('the way ahead from earlier drives', () => {
	it('takes the time and line of a drive up to the place, not past it', () => {
		const way = onwardTo(straight(180), PLACE)!;
		expect(way.s).toBe(180);
		expect(way.line.at(-1)![1]).toBeCloseTo(10.018, 6);
		expect(way.line[0][1]).toBeCloseTo(10.003, 6);
	});

	it('leaves out a drive that went elsewhere or stopped on the way', () => {
		expect(
			onwardTo(
				track([
					[0.003, 30],
					[-0.01, 90]
				]),
				PLACE
			)
		).toBeNull();
		expect(
			onwardTo(
				track([
					[0.003, 30],
					[0.0031, 400],
					[0.018, 500]
				]),
				PLACE
			)
		).toBeNull();
	});

	it('leaves out a drive that was silent for long right after the spot', () => {
		expect(
			onwardTo(
				track([
					[-0.001, -10],
					[0.018, 9000]
				]),
				PLACE
			)
		).toBeNull();
		expect(onwardTo(track([[0.018, 9000]]), PLACE)).toBeNull();
	});

	it('answers with the middle one, or nothing', () => {
		const ways = [straight(600), straight(180), straight(240)];
		expect(middleWay(ways, PLACE)!.s).toBe(240);
		expect(middleWay([track([[0.001, 10]])], PLACE)).toBeNull();
	});
});

/** 10 km of approach to the spot in `s` seconds, one fix every 100 m. */
const approach = Array.from({ length: 101 }, (_, i) => i / 100);
const earlier = (s: number) => track(approach.map((f) => [0.09 * (f - 1), s * (f - 1)]));
/** The running drive over the same way, `stand` seconds still halfway. */
const running = (s: number, stand = 0) =>
	approach.flatMap((f) => {
		const fix = { lat: 10 + 0.09 * (f - 1), lon: 20, t: 5000 + s * f + (f > 0.5 ? stand : 0) };
		return f === 0.5 && stand ? [fix, { ...fix, t: fix.t + stand }] : [fix];
	});

describe('the running drive against the earlier ones', () => {
	const three = [earlier(600), earlier(600), earlier(600)];

	it('takes a slower drive as slower, not a faster one as faster', () => {
		expect(paceOf(running(900), three)).toBeCloseTo(1.5, 1);
		expect(paceOf(running(600), three)).toBeCloseTo(1, 1);
		expect(paceOf(running(300, 400), three)).toBe(1);
	});

	it('does not count a stand as slowness', () => {
		expect(paceOf(running(600, 200), three)).toBeCloseTo(1, 1);
	});

	it('has no pace from too few earlier drives or too short a drive', () => {
		expect(paceOf(running(900), three.slice(1))).toBe(1);
		expect(paceOf(running(300), three)).toBe(1);
	});

	it('fades the pace over the rest of the way', () => {
		expect(paced(30, 1)).toBe(30);
		expect(paced(30, 1.5)).toBeGreaterThan(40);
		expect(paced(3600, 1.5)).toBeCloseTo(3660, 0);
	});

	it('counts from the present once the position is older than the way takes', () => {
		const now = 1_000_000_000;
		expect(arrival(now - 20_000, 300, now)).toBe(now + 280_000);
		expect(arrival(now - 90_000, 60, now)).toBe(now - 30_000);
		expect(arrival(now - 400_000, 120, now)).toBe(now + 120_000);
	});
});
