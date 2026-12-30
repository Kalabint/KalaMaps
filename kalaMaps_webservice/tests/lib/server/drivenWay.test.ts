import { describe, it, expect } from 'vitest';
import { drivenWay, headingOf } from '$lib/server/drivenWay';
import type { PassTrack } from '$lib/server/storage/passes';

/** Noon of an invented day, epoch s, and the car that is followed. */
const NOON = 1_000_036_800;
const CAR = {
	lng: 8,
	lat: 47,
	kmh: 50,
	horizonS: 120,
	at: NOON,
	device: { serverId: 'alpha', deviceId: 1 }
};
const KY = 111320;
const KX = KY * Math.cos((CAR.lat * Math.PI) / 180);
const at = (e: number, n: number): [number, number] => [CAR.lng + e / KX, CAR.lat + n / KY];
const metres = (p: { lon: number; lat: number }) => [
	(p.lon - CAR.lng) * KX,
	(p.lat - CAR.lat) * KY
];

type Corner = [number, number];

/** A drive along `corners` (metres east and north of the car), a fix every 14 m or so. */
function drive(
	corners: Corner[],
	{ kmh = 50, standS = 0, deviceId = 2, hour = 12 } = {}
): PassTrack {
	const mps = kmh / 3.6;
	const pts: number[][] = [];
	let t = 0;
	for (let i = 0; i + 1 < corners.length; i++) {
		const [a, b] = [corners[i], corners[i + 1]];
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const n = Math.max(1, Math.round(len / mps));
		for (let k = i ? 1 : 0; k <= n; k++) {
			if (pts.length) t += len / n / mps;
			pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, t]);
		}
	}
	const end = pts[pts.length - 1];
	if (standS) pts.push([end[0], end[1], end[2] + standS]);
	// `first` is the time at the car.
	const pass = pts.reduce((p, q) => (Math.hypot(q[0], q[1]) < Math.hypot(p[0], p[1]) ? q : p))[2];
	const first = NOON - 7 * 86_400 + (hour - 12) * 3600;
	return {
		serverId: 'alpha',
		deviceId,
		first,
		last: first,
		fixes: Float64Array.from(pts.flatMap(([e, n, s]) => [...at(e, n), s - pass]))
	};
}
const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);
const north = (m: number, e = 0): Corner[] => [
	[e, -400],
	[e, m]
];

describe('drivenWay', () => {
	it('gives both ways of a fork with the share that took each', () => {
		const right: Corner[] = [
			[0, -400],
			[0, 500],
			[1500, 500]
		];
		const w = drivenWay([...times(7, () => drive(north(2500))), ...times(3, () => drive(right))], CAR)!;
		expect(w.passes).toBe(10);
		// Straight on, in the speed that was driven, for the horizon.
		const end = w.segments[w.segments.length - 1];
		expect(Math.abs(metres(end)[0])).toBeLessThan(1);
		expect(end.t_s).toBeGreaterThanOrEqual(120);
		expect(end.speed_kmh).toBeCloseTo(50, 0);
		const before = w.segments[10].share;
		expect(end.share / before).toBeCloseTo(0.7, 2);
		expect(w.branches).toHaveLength(1);
		expect(w.branches[0].share / before).toBeCloseTo(0.3, 2);
		// It leaves the main way at the junction and goes east.
		expect(metres(w.segments[w.branches[0].at])[1]).toBeGreaterThan(480);
		expect(metres(w.segments[w.branches[0].at])[1]).toBeLessThan(560);
		expect(metres(w.branches[0].segments.at(-1)!)[0]).toBeGreaterThan(500);
	});

	it('gives a way that forks off another branch, parting from the main way where that one does', () => {
		const right: Corner[] = [[0, -400], [0, 500], [1500, 500]];
		const rightThenNorth: Corner[] = [[0, -400], [0, 500], [400, 500], [400, 2000]];
		const w = drivenWay(
			[
				...times(10, () => drive(north(2500))),
				...times(5, () => drive(right)),
				...times(3, () => drive(rightThenNorth))
			],
			CAR
		)!;
		expect(w.branches).toHaveLength(2);
		const [first, second] = w.branches;
		expect(second.at).toBe(first.at);
		expect(metres(first.segments.at(-1)!)[1]).toBeCloseTo(500, 0);
		// Only its own stretch: it starts at the second junction, not at the first.
		expect(metres(second.segments[0])[0]).toBeGreaterThan(350);
		expect(metres(second.segments.at(-1)!)[1]).toBeGreaterThan(800);
		expect(second.share).toBeLessThan(first.share);
	});

	it('takes a scatter around one place for no way', () => {
		// A phone lying 10 m beside the road: 30 fixes within 100 m.
		const scatter = drive(
			Array.from({ length: 30 }, (_, i): Corner => [10 + (i % 2) * 40, -45 + i * 3])
		);
		const real = times(2, () => drive(north(2500)));
		const w = drivenWay([...real, ...times(5, () => scatter)], CAR)!;
		expect(w.passes).toBe(2);
		expect(w.branches).toEqual([]);
		expect(metres(w.segments.at(-1)!)[1]).toBeGreaterThan(1000);
		expect(drivenWay([scatter], CAR)).toBeNull();
	});

	it('counts a drive that ends soon after the car but came from far', () => {
		const arrived = drive([
			[0, -400],
			[0, 100]
		]);
		expect(drivenWay([arrived], CAR)!.passes).toBe(1);
	});

	it('is one real track, never the mean of two', () => {
		const left: Corner[] = [[0, -400], [0, 300], [-900, 1200]];
		const right: Corner[] = [[0, -400], [0, 300], [900, 1200]];
		const w = drivenWay([...times(5, () => drive(left)), ...times(5, () => drive(right))], CAR)!;
		for (const p of w.segments) {
			const [e, n] = metres(p);
			if (n > 340) expect(Math.abs(Math.abs(e) - (n - 300))).toBeLessThan(5);
		}
	});

	it('keeps to the side road the car came by, not to the busy road beside it', () => {
		// The side road closes up on the main road from the west, runs along it and turns off.
		const side: Corner[] = [[-200, -400], [-10, -60], [0, 0], [0, 150], [-600, 700]];
		const main = () => drive(north(2500, 15));
		const tracks = [...times(20, main), ...times(3, () => drive(side))];
		const trail = [at(-1, -5), at(-10, -60), at(-66, -160), at(-122, -260), at(-178, -360)];
		expect(metres(drivenWay(tracks, CAR, trail)!.segments.at(-1)!)[0]).toBeLessThan(-300);
		// Without its own way the car could be on either: the busy one is likelier.
		expect(metres(drivenWay(tracks, CAR)!.segments.at(-1)!)[0]).toBeCloseTo(15, 0);
	});

	it('goes round a hairpin and does not cut across to the other leg', () => {
		const hairpin: Corner[] = [[0, -400], [0, 300], [30, 320], [40, 300], [40, -900]];
		const w = drivenWay(times(6, () => drive(hairpin, { kmh: 36 })), { ...CAR, kmh: 36 })!;
		const track = w.segments.map(metres);
		expect(Math.max(...track.map(([, n]) => n))).toBeGreaterThan(290);
		expect(track.at(-1)![0]).toBeCloseTo(40, 0);
		expect(w.segments[2].heading).toBeCloseTo(0, 0);
		expect(w.segments.at(-1)!.heading).toBeCloseTo(180, 0);
		for (let i = 1; i < track.length; i++)
			expect(Math.hypot(track[i][0] - track[i - 1][0], track[i][1] - track[i - 1][1])).toBeLessThan(26);
	});

	it("counts the car's own drives and those at the same hour for more", () => {
		const right: Corner[] = [[0, -400], [0, 500], [1500, 500]];
		const goesRight = (over: object) =>
			metres(
				drivenWay(
					[...times(4, () => drive(north(2500), { hour: 22 })), drive(right, { hour: 22, ...over })],
					CAR
				)!.segments.at(-1)!
			)[0] > 500;
		expect(goesRight({})).toBe(false);
		expect(goesRight({ deviceId: 1 })).toBe(true);
		expect(goesRight({ hour: 12 })).toBe(true);
	});

	it('ends where the drives ended and says how many did', () => {
		const parks = times(6, () => drive(north(400), { standS: 1800 }));
		const w = drivenWay([...parks, ...times(4, () => drive(north(2500)))], CAR)!;
		const before = w.segments[5].share;
		expect(w.segments.at(-1)!.share / before).toBeCloseTo(0.4, 2);
		expect(w.ends).toHaveLength(1);
		expect(w.ends[0].share).toBeCloseTo(0.6, 2);
		expect(metres(w.ends[0])[1]).toBeGreaterThan(350);
		// Most stopped there, so the line does; were it the fewer, it would go on.
		expect(metres(w.segments.at(-1)!)[1]).toBeLessThan(450);
		const few = drivenWay(
			[...times(4, () => drive(north(400), { standS: 1800 })), ...times(6, () => drive(north(2500)))],
			CAR
		)!;
		expect(metres(few.segments.at(-1)!)[1]).toBeGreaterThan(1000);

		const all = drivenWay(parks, CAR)!;
		expect(metres(all.segments.at(-1)!)[1]).toBeGreaterThan(370);
		expect(all.segments.at(-1)!.t_s).toBeLessThan(60);
		expect(all.ends[0].share).toBeCloseTo(1, 2);
	});

	it('ends a short errand up a side way at its goal, not where the car went after it', () => {
		// 90 m in, a minute and a half there, out the same way and on to the north.
		const errand = (): PassTrack => {
			const there = drive(
				[
					[0, -400],
					[0, 300],
					[90, 300]
				],
				{ standS: 90 }
			).fixes;
			const out = drive([
				[90, 300],
				[0, 300],
				[0, 2000]
			]).fixes;
			const on = there[there.length - 1];
			return {
				...drive(north(300)),
				fixes: Float64Array.from([
					...there,
					...out.map((v, i) => (i % 3 === 2 ? v - out[2] + on : v))
				])
			};
		};
		const w = drivenWay(times(4, errand), { ...CAR, horizonS: 200 })!;
		const [e, n] = metres(w.segments.at(-1)!);
		expect(e).toBeGreaterThan(60);
		expect(n).toBeCloseTo(300, -2);
		expect(w.ends[0].share).toBeCloseTo(1, 2);
	});

	it('ends a way that goes in and comes out again at the turn', () => {
		const outAndBack: Corner[] = [
			[0, -400],
			[0, 500],
			[6, 505],
			[6, -900]
		];
		const w = drivenWay(times(4, () => drive(outAndBack)), CAR)!;
		expect(metres(w.segments.at(-1)!)[1]).toBeGreaterThan(440);
		expect(metres(w.segments.at(-1)!)[1]).toBeLessThan(530);
		expect(w.segments.at(-1)!.heading).toBeCloseTo(0, 0);
		expect(w.ends[0].share).toBeCloseTo(1, 2);
	});

	it('leaves out the manoeuvring about the place where it ends', () => {
		const parking: Corner[] = [
			[0, -400],
			[0, 400],
			[25, 410],
			[0, 420],
			[25, 430],
			[5, 410]
		];
		const w = drivenWay(times(4, () => drive(parking, { standS: 900 })), CAR)!;
		expect(metres(w.segments.at(-1)!)[1]).toBeLessThan(430);
		for (const p of w.segments) expect(Math.abs(metres(p)[0])).toBeLessThan(15);
	});

	it('goes on round a tight hairpin whose legs soon part, and round a block', () => {
		const hairpin: Corner[] = [
			[0, -400],
			[0, 300],
			[8, 310],
			[16, 300],
			[16, 250],
			[200, 0],
			[200, -900]
		];
		const round: Corner[] = [
			[0, -400],
			[0, 200],
			[100, 200],
			[100, 100],
			[-900, 100]
		];
		for (const way of [hairpin, round]) {
			const w = drivenWay(times(4, () => drive(way, { kmh: 36 })), { ...CAR, kmh: 36 })!;
			expect(w.segments.at(-1)!.t_s).toBeGreaterThanOrEqual(120);
			expect(w.ends).toEqual([]);
		}
	});

	it('has a direction also where the drives stopped right at the car', () => {
		const w = drivenWay(times(4, () => drive(north(20), { standS: 1800 })), CAR);
		for (const p of w?.segments ?? []) expect(Number.isFinite(p.speed_kmh + p.heading)).toBe(true);
	});

	it('goes as far as it is asked to, past the horizon', () => {
		const slow = times(5, () => drive(north(4000), { kmh: 20 }));
		const car = { ...CAR, kmh: 20 };
		const n = (w: ReturnType<typeof drivenWay>) => metres(w!.segments.at(-1)!)[1];
		expect(n(drivenWay(slow, car))).toBeLessThan(900);
		expect(n(drivenWay(slow, { ...car, reachM: 3000 }))).toBeGreaterThan(2999);
		// Where the drives stopped it still ends.
		const parks = times(5, () => drive(north(900), { kmh: 20, standS: 1800 }));
		expect(n(drivenWay(parks, { ...car, reachM: 3000 }))).toBeLessThan(1000);
	});

	it('does not count a red light as an end, but the time it takes', () => {
		const lights = (): PassTrack => {
			const a = drive(north(400), { standS: 60 }).fixes;
			const b = drive([[0, 400], [0, 2500]]).fixes;
			const on = a[a.length - 1];
			return {
				...drive(north(400)),
				fixes: Float64Array.from([...a, ...b.map((v, i) => (i % 3 === 2 ? v - b[2] + on : v))])
			};
		};
		const w = drivenWay(times(4, lights), CAR)!;
		expect(w.ends).toEqual([]);
		const behind = w.segments.find((p) => metres(p)[1] > 450)!;
		expect(behind.t_s).toBeGreaterThan(450 / (50 / 3.6) + 50);
	});

	it('a track that is lost says nothing about the way behind the hole', () => {
		const lost = times(5, () => drive(north(400)));
		const w = drivenWay([...lost, ...times(5, () => drive(north(2500)))], CAR)!;
		expect(w.segments.at(-1)!.share).toBeCloseTo(w.segments[0].share, 5);
		expect(w.ends).toEqual([]);
	});

	it('goes through a tunnel with the time the earlier drives took', () => {
		const through = () => {
			const t = drive(north(5000), { kmh: 90 });
			const kept: number[] = [];
			for (let i = 0; i < t.fixes.length; i += 3) {
				const n = (t.fixes[i + 1] - CAR.lat) * KY;
				if (n <= 200 || n >= 3400) kept.push(...t.fixes.slice(i, i + 3));
			}
			return { ...t, fixes: Float64Array.from(kept) };
		};
		const w = drivenWay(times(3, through), { ...CAR, kmh: 90, horizonS: 180 })!;
		const out = w.segments.find((p) => metres(p)[1] >= 3400)!;
		expect(out.t_s).toBeCloseTo(3400 / 25, -1);
	});

	it('is less sure of one drive than of many, and has no answer without any', () => {
		const share = (n: number) => drivenWay(times(n, () => drive(north(2500))), CAR)!.segments[0].share;
		expect(share(1)).toBeLessThan(0.7);
		expect(share(20)).toBeGreaterThan(0.9);
		expect(drivenWay([], CAR)).toBeNull();
	});

	it('starts at the pace of the car and goes over to that of the drives', () => {
		const usual = times(5, () => drive(north(4000), { kmh: 80 }));
		const w = drivenWay(usual, { ...CAR, kmh: 40 })!;
		expect(w.segments[0].speed_kmh).toBeLessThan(50);
		expect(w.segments.at(-1)!.speed_kmh).toBeGreaterThan(75);
	});
});

describe('headingOf', () => {
	it('takes the way travelled before the reported course', () => {
		expect(headingOf(CAR, [at(0, -2), at(-30, 0)], 0)).toBeCloseTo(90, 0);
	});
	it('falls back to the course with no trail, or one that begins too far away', () => {
		expect(headingOf(CAR, [], 215)).toBe(215);
		expect(headingOf(CAR, [at(0, -2), at(0, -500)], 215)).toBe(215);
		expect(headingOf(CAR, [], null)).toBeNull();
	});
});
