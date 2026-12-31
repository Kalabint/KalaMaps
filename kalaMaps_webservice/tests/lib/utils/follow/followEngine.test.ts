import { describe, it, expect } from 'vitest';
import { FollowEngine, type FollowFix } from '$lib/utils/follow/followEngine';
import { followFixes } from '$lib/utils/follow/liveMotion';

// A car running north at 20 m/s, watched at 50 frames a second against a set clock.
const M = 111_195;
const V = 20;
const T0 = 1_700_000_000_000;
const FRAME = 20;

/** A fix at `s` seconds, `m` metres north. */
const at = (s: number, m: number, v = V, ahead = 0): FollowFix => ({
	ts: T0 + s * 1000 + ahead,
	lat: 47 + m / M,
	lng: 8,
	speed: v * 3.6,
	// North; a course of 0 is what some protocols send for none.
	course: 360
});
const drive = (s: number) => at(s, V * s);
const north = (lat: number) => (lat - 47) * M;

/** An update: at local second `s`, these fixes. */
type Feed = [s: number, fixes: FollowFix[]][];

/** Fixes a second, `batch` in an update, each update `late` s after its newest fix. */
const feed = (seconds: number, batch = 1, late = 0.3, fix = drive): Feed =>
	Array.from({ length: Math.floor(seconds / batch) }, (_, i) => {
		const first = i * batch;
		return [first + batch - 1 + late, Array.from({ length: batch }, (_, k) => fix(first + k))];
	});

interface Frame {
	s: number;
	m: number;
	newest: number;
}

function watch(updates: Feed, to: number, engine = new FollowEngine()): Frame[] {
	const frames: Frame[] = [];
	let sent = 0;
	let newest = 0;
	for (let ms = 0; ms <= to * 1000; ms += FRAME) {
		while (sent < updates.length && updates[sent][0] * 1000 <= ms) {
			const fixes = updates[sent++][1];
			engine.push(fixes, T0 + ms);
			newest = north(fixes[fixes.length - 1].lat);
		}
		const step = engine.step(T0 + ms);
		if (step) frames.push({ s: ms / 1000, m: north(step.sample.latitude), newest });
	}
	return frames;
}

const from = (frames: Frame[], s: number) => frames.filter((f) => f.s >= s);
const steps = (frames: Frame[]) => frames.slice(1).map((f, i) => f.m - frames[i].m);

describe('a followed vehicle stands where it is now', () => {
	it.each([
		['a fix a second', 1],
		['three a batch every 3 s', 3]
	])('leaves no received fix ahead and keeps to the driven way, %s', (_, batch) => {
		const frames = from(watch(feed(60, batch), 55), 20);
		// No received fix lies ahead.
		expect(Math.max(...frames.map((f) => f.newest - f.m))).toBeLessThan(1 + 5 * (batch - 1));
		// The truth is at V * s; the feed's steady 0.3 s are made up for.
		expect(Math.max(...frames.map((f) => Math.abs(f.m - V * f.s)))).toBeLessThan(5 * batch);
		// Evenly, and never back.
		for (const step of steps(frames)) {
			expect(step).toBeGreaterThanOrEqual(0);
			expect(step).toBeLessThan(2 * V * (FRAME / 1000));
		}
	});

	it.each([1, 5])('starts where it should be, a fix every %i s', (spacing) => {
		const updates = feed(60).filter((_, i) => i % spacing === 0);
		const frames = watch(updates, 30);
		expect(Math.max(...frames.map((f) => Math.abs(f.m - V * f.s)))).toBeLessThan(2);
	});

	it('stands on a stored place, and runs the way from it in a moment once live', () => {
		const engine = new FollowEngine();
		engine.push(drive(0), T0 + 600_000);
		engine.step(T0 + 600_000);
		expect(north(engine.step(T0 + 600_500)!.sample.latitude)).toBeCloseTo(0, 3);
		engine.push(drive(30), T0 + 601_000);
		let m = 0;
		for (let ms = 601_000; ms <= 604_000; ms += FRAME)
			m = north(engine.step(T0 + ms)!.sample.latitude);
		expect(m).toBeGreaterThan(V * 30);
	});

	it('is not left behind where every update is delivered late', () => {
		const frames = from(watch(feed(60, 1, 1.2), 55), 20);
		expect(Math.max(...frames.map((f) => Math.abs(f.m - V * f.s)))).toBeLessThan(3);
	});

	it('never goes back where updates come late and unevenly', () => {
		const late = [0.2, 1.4, 0.3, 0.2, 2.5, 0.4, 0.2, 0.9];
		const updates: Feed = Array.from({ length: 60 }, (_, s) => [s + late[s % 8], [drive(s)]]);
		updates.sort((a, b) => a[0] - b[0]);
		for (const step of steps(from(watch(updates, 60), 5))) expect(step).toBeGreaterThanOrEqual(0);
	});

	// Braking at 3 m/s2 from 20 m/s, at the place from 36.7 s on.
	const braking = (s: number) => {
		const t = Math.max(0, Math.min(s - 30, V / 3));
		const way = V * Math.min(s, 30) + V * t - 1.5 * t * t;
		return at(s, way, V - 3 * t);
	};

	it.each([1, 2])('is not run far past where a device stops, %i fixes an update', (batch) => {
		const frames = watch(feed(60, batch, 0.3, braking), 55);
		const stop = north(braking(50).lat);
		expect(Math.max(...frames.map((f) => f.m)) - stop).toBeLessThan(6);
		for (const step of steps(from(frames, 20))) expect(step).toBeGreaterThanOrEqual(0);
	});

	it('runs on from a feed gone silent for a little over its spacing, and rests', () => {
		const engine = new FollowEngine();
		const frames = watch(feed(20, 1), 60, engine);
		const newest = V * 19;
		const end = frames.at(-1)!.m;
		expect(end).toBeGreaterThan(newest + V);
		expect(end).toBeLessThan(newest + 2.2 * V);
		expect(frames.at(-500)!.m).toBeCloseTo(end, 1);
		expect(engine.step(T0 + 60_000)!.settled).toBe(true);
	});

	it('runs a long way back into the feed in a moment, never in one frame', () => {
		const updates = feed(80, 1).filter(([s]) => s < 10 || s > 60);
		const frames = from(watch(updates, 75), 9);
		for (const step of steps(frames)) {
			expect(step).toBeGreaterThanOrEqual(0);
			expect(step).toBeLessThan(25);
		}
		expect(Math.abs(frames.at(-1)!.m - V * 75)).toBeLessThan(5);
	});

	it('goes on from where it was after a hidden page', () => {
		const engine = new FollowEngine();
		for (let s = 0; s <= 10; s++) engine.push(drive(s), T0 + s * 1000);
		for (let ms = 10_000; ms <= 11_000; ms += FRAME) engine.step(T0 + ms);
		const before = north(engine.step(T0 + 11_000)!.sample.latitude);
		for (let s = 11; s <= 80; s++) engine.push(drive(s), T0 + s * 1000);
		expect(north(engine.step(T0 + 80_000)!.sample.latitude)).toBeCloseTo(before, 0);
		let was = before;
		for (let ms = 80_000; ms <= 84_000; ms += FRAME) {
			const m = north(engine.step(T0 + ms)!.sample.latitude);
			expect(m - was).toBeLessThan(40);
			was = m;
		}
		expect(was).toBeGreaterThan(V * 80);
	});

	it('takes a device clock an hour ahead as any other', () => {
		const ahead = (s: number) => at(s, V * s, V, 3_600_000);
		const frames = from(watch(feed(60, 1, 0.3, ahead), 55), 20);
		expect(Math.max(...frames.map((f) => f.newest - f.m))).toBeLessThan(1);
		// Its 0.3 s cannot be told from its clock, so they are not made up for.
		expect(Math.max(...frames.map((f) => Math.abs(f.m - V * f.s)))).toBeLessThan(10);
	});

	it('shows two feeds of one car at one place', () => {
		const one = from(watch(feed(60, 1, 0.2), 55), 20);
		const other = from(watch(feed(60, 3, 0.8), 55), 20);
		expect(Math.max(...one.map((f, i) => Math.abs(f.m - other[i].m)))).toBeLessThan(25);
	});

	it('drives evenly over a second record written right after the regular one', () => {
		const updates = feed(60).flatMap(([s, fixes]): Feed => {
			if (Math.floor(s) % 3) return [[s, fixes]];
			const f = fixes[0];
			const pair = { ...drive(Math.floor(s) + 1), ts: f.ts + 20 };
			return [
				[s, fixes],
				[s + 0.02, [pair]]
			];
		});
		const frames = from(watch(updates, 55), 20);
		for (const step of steps(frames)) {
			expect(step).toBeGreaterThanOrEqual(0);
			expect(step).toBeLessThan(2 * V * (FRAME / 1000));
		}
	});

	it('keeps to the forecast way through a bend, and to its heading without one', () => {
		// North, then east at 60 m.
		const corner = 47 + 60 / M;
		const east = 8 + 200 / (M * Math.cos((47 * Math.PI) / 180));
		const run = (way: [number, number][]) => {
			const engine = new FollowEngine();
			engine.setWay(way);
			for (let s = 0; s <= 2; s++) engine.push(drive(s), T0 + s * 1000);
			let step = engine.step(T0 + 2000)!;
			for (let ms = 2000; ms <= 3800; ms += FRAME) step = engine.step(T0 + ms)!;
			return step.sample;
		};
		const on = run([
			[8, 47],
			[8, corner],
			[east, corner]
		]);
		// The corner itself is read rounded.
		expect(on.latitude).toBeCloseTo(corner, 5);
		expect(on.longitude).toBeGreaterThan(8.00005);
		expect(on.course).toBeCloseTo(90, 0);
		expect(run([]).longitude).toBe(8);
	});

	it('counts and names the fixes it has not reached', () => {
		const engine = new FollowEngine();
		engine.push([drive(0), drive(1)], T0 + 1000);
		expect(engine.step(T0 + 1000)!.passedTs).toBe(T0 + 1000);
		engine.push([drive(2), drive(3)], T0 + 3000);
		const step = engine.step(T0 + 3000 + FRAME)!;
		expect(step.ahead.map((f) => f.ts)).toEqual([T0 + 2000, T0 + 3000]);
		let crossed = 0;
		for (let ms = 3000; ms <= 6000; ms += FRAME) crossed += engine.step(T0 + ms)!.crossed;
		expect(crossed).toBe(2);
	});
});

// Roads in the plane: metres east and north of an invented origin.
type Road = (d: number) => [number, number];
const K = Math.cos((47 * Math.PI) / 180);
const lngLat = ([x, y]: [number, number]): [number, number] => [8 + x / M / K, 47 + y / M];

/** A bend to the right of radius `r`, entered northwards after `lead` metres. */
const bend =
	(r: number, lead: number): Road =>
	(d) => {
		const a = Math.max(0, d - lead) / r;
		return d < lead ? [0, d] : [r * (1 - Math.cos(a)), lead + r * Math.sin(a)];
	};

/** How far `p` lies beside `road`. */
const beside = (road: Road, [x, y]: [number, number]) => {
	let best = Infinity;
	for (let d = -100; d < 4000; d += 0.5) {
		const [a, b] = road(d);
		best = Math.min(best, Math.hypot(a - x, b - y));
	}
	return best;
};

/**
 * A car at `v` m/s on `road`, a fix every `every` s, 0.3 s late; `way(s)` is the
 * forecast's at second `s`. Returns how far beside the road each frame stands.
 */
function across(road: Road, v: number, every: number, to: number, way?: (s: number) => number[][]) {
	const engine = new FollowEngine();
	const frames: { s: number; off: number }[] = [];
	let sent = 0;
	for (let ms = 0; ms <= to * 1000; ms += FRAME) {
		while (sent * every * 1000 + 300 <= ms) {
			const s = sent++ * every;
			const [from, ahead] = [road(v * s), road(v * s + 1)];
			const course = (Math.atan2(ahead[0] - from[0], ahead[1] - from[1]) * 180) / Math.PI;
			const [lng, lat] = lngLat(from);
			engine.push(
				{ ts: T0 + s * 1000, lat, lng, speed: v * 3.6, course: ((course + 359.999) % 360) + 0.001 },
				T0 + ms
			);
		}
		if (way) engine.setWay(way(ms / 1000) as [number, number][]);
		const sample = engine.step(T0 + ms)?.sample;
		if (!sample) continue;
		const x = (sample.longitude - 8) * M * K;
		frames.push({ s: ms / 1000, off: beside(road, [x, north(sample.latitude)]) });
	}
	return frames;
}

const worst = (frames: { s: number; off: number }[], after = 0) =>
	Math.max(...frames.filter((f) => f.s >= after).map((f) => f.off));

/** The forecast's way from where the car is at second `s`; past `exit` m it may turn off. */
const wayOf = (road: Road, v: number, s: number, exit = Infinity) =>
	Array.from({ length: 30 }, (_, i) => {
		const d = v * Math.floor(s) + 10 * i;
		if (d <= exit) return lngLat(road(d));
		const [x, y] = road(exit);
		return lngLat([x + (d - exit) * 0.6, y + (d - exit) * 0.8]);
	});

describe('across the road', () => {
	const long = bend(300, 100);

	it('keeps to a long bend without a forecast', () => {
		expect(worst(across(long, 17, 1, 30), 3)).toBeLessThan(2);
	});

	it('is back on the road within a moment after a corner missed at 15 km/h', () => {
		const corner: Road = (d) => (d < 25 ? [0, d] : [d - 25, 25]);
		const frames = across(corner, 4.2, 5, 30);
		// The fix past the corner is taken at 10 s and arrives 0.3 s later.
		expect(worst(frames.filter((f) => f.s < 10.3))).toBeGreaterThan(4);
		expect(worst(frames, 11.5)).toBeLessThan(4);
	});

	it('swings no further than the fixes scatter, on a straight with a noisy course', () => {
		const engine = new FollowEngine();
		// Even between -1 and 1, the same in every run.
		const noise = (i: number, k: number) => ((Math.sin(i * 12.9898 + k) * 43758.5453) % 1) || 0;
		const v = 60 / 3.6;
		const xs: number[] = [];
		let sent = 0;
		for (let ms = 0; ms <= 90_000; ms += FRAME) {
			while (sent * 1000 + 5000 <= ms) {
				const [lng, lat] = lngLat([3 * noise(sent, 1), v * sent + 3 * noise(sent, 2)]);
				const course = (360 + 2 * noise(sent, 3)) % 360 || 360;
				engine.push({ ts: T0 + sent * 1000, lat, lng, speed: 60, course }, T0 + ms);
				sent++;
			}
			const sample = engine.step(T0 + ms)?.sample;
			if (sample && ms > 20_000) xs.push((sample.longitude - 8) * M * K);
		}
		// The largest sideways way between two turns.
		let from = xs[0];
		let far = xs[0];
		let swing = 0;
		for (const x of xs) {
			if (Math.abs(x - from) >= Math.abs(far - from)) far = x;
			else if (Math.abs(x - far) > 0.1) [from, far] = [far, x];
			swing = Math.max(swing, Math.abs(far - from));
		}
		expect(swing).toBeLessThan(6);
	});

	it('does not swing between two exits that take turns', () => {
		const road: Road = (d) => [0, d];
		const way = (s: number) => wayOf(road, 17, s, Math.floor(s / 2) % 2 ? 300 : Infinity);
		expect(worst(across(road, 17, 1, 16, way))).toBeLessThan(1);
	});

	it('stays on the road where the way is lost and found again', () => {
		const tight = bend(80, 50);
		const way = (s: number) => (Math.floor(s / 2) % 4 === 3 ? [] : wayOf(tight, 12, s));
		expect(worst(across(tight, 12, 1, 24, way), 3)).toBeLessThan(1.5);
	});
});

describe('after a hidden page', () => {
	// 20 m/s north, then east round a corner at 1000 m; watched to 40 s, back at 100 s.
	const road: Road = (d) => (d < 1000 ? [0, d] : [d - 1000, 1000]);
	const fix = (s: number): FollowFix => {
		const [lng, lat] = lngLat(road(20 * s));
		return { ts: T0 + s * 1000, lat, lng, speed: 72, course: 20 * s < 1000 ? 360 : 90 };
	};

	/** Watched to 40 s, then the page is away; `late` s after it is back the fixes in between come. */
	function back(late: number | null, seen = 40, to = 100) {
		const engine = new FollowEngine();
		const frames: { s: number; off: number; d: number }[] = [];
		const frame = (s: number) => {
			const sample = engine.step(T0 + s * 1000)!.sample;
			const p: [number, number] = [(sample.longitude - 8) * M * K, north(sample.latitude)];
			frames.push({ s, off: beside(road, p), d: p[0] + p[1] });
		};
		for (let s = 0; s < seen; s++) {
			engine.push(fix(s), T0 + s * 1000 + 300);
			for (let ms = 300; ms < 1300; ms += FRAME) frame(s + ms / 1000);
		}
		engine.expectFill();
		engine.push(fix(to), T0 + to * 1000 + 300);
		for (let ms = 300; ms < 6000; ms += FRAME) {
			if (late !== null && ms - 300 >= late * 1000 && ms - 300 < late * 1000 + FRAME)
				engine.fill(Array.from({ length: to - seen }, (_, i) => fix(seen + i)));
			if (ms % 1000 === 300 && ms > 1000) {
				const s = to + Math.floor(ms / 1000);
				engine.push(fix(s), T0 + s * 1000 + 300);
			}
			frame(to + ms / 1000);
		}
		return { after: frames.filter((f) => f.s >= to), newest: 20 * (to + 5) };
	}

	it.each([0, 1])('runs the way driven, its fixes coming %i s after the newest', (late) => {
		const { after, newest } = back(late);
		expect(worst(after)).toBeLessThan(5);
		expect(after[after.length - 1].d).toBeGreaterThan(newest - 20);
	});

	it('goes straight after a moment where the fixes in between never come', () => {
		const { after } = back(null);
		expect(after.filter((f) => f.s < 101.5).every((f) => f.off < 5)).toBe(true);
		expect(after[after.length - 1].off).toBeLessThan(5);
		expect(worst(after)).toBeGreaterThan(100);
	});

	it('goes straight where the way is too long to be seen going by', () => {
		const { after } = back(0, 20, 180);
		expect(worst(after)).toBeGreaterThan(100);
		expect(after[after.length - 1].off).toBeLessThan(5);
	});
});

describe('a feed that arrives in bursts', () => {
	// A record every second; four of them arrive one after another every 4 s.
	const bursts = feed(60, 4).flatMap(([s, fixes]): Feed => fixes.map((f) => [s, [f]]));
	const straight: [number, number][] = [
		[8, 47],
		[8, 47 + 3000 / M]
	];

	/** The speed on screen over the driven one, per half second, after the first bursts. */
	function halves(way?: [number, number][]) {
		const engine = new FollowEngine();
		if (way) engine.setWay(way);
		const m = from(watch(bursts, 55, engine), 20)
			.filter((_, i) => i % (500 / FRAME) === 0)
			.map((f) => f.m);
		return steps(m.map((m) => ({ s: 0, m, newest: 0 }))).map((step) => step / (V / 2));
	}

	it('keeps moving in every silence on a way', () => {
		expect(Math.min(...halves(straight))).toBeGreaterThan(0.5);
	});

	it('slows in the silence without a way', () => {
		// The run-on is at rest; only the correction, a fifth of the speed, still moves it.
		expect(Math.min(...halves())).toBeLessThan(0.25);
	});

	it('rests as ever where an evenly sending device on a way falls silent', () => {
		const engine = new FollowEngine();
		engine.setWay(straight);
		const frames = watch(feed(20), 60, engine);
		const end = frames.at(-1)!.m;
		expect(end).toBeGreaterThan(V * 20);
		expect(end).toBeLessThan(V * 19 + 2.2 * V);
		expect(frames.at(-500)!.m).toBeCloseTo(end, 1);
		expect(engine.step(T0 + 60_000)!.settled).toBe(true);
	});
});

describe('a hole in the feed with nothing on its way', () => {
	it('is crossed at once', () => {
		const updates = feed(60).filter(([s]) => s < 20 || s > 40);
		const frames = watch(updates, 45);
		const at = (s: number) => frames.find((f) => f.s >= s)!.m;
		// The first fix after the hole arrives at 41.3 s.
		expect(at(41.8)).toBeGreaterThan(at(41.2) + 20);
	});
});

describe('a steady speed', () => {
	/** Per half second, the speed on screen over the driven one, after the feed is learnt. */
	function ratios(
		kmh: number,
		spacing: number,
		pairs: boolean,
		jitter: number,
		delay = 0.2
	): number[] {
		const v = kmh / 3.6;
		const fix = (s: number) => at(s, v * s, v);
		const engine = new FollowEngine();
		const out: number[] = [];
		const late = [0, 1, 0.3, 0.8, 0.1, 0.6];
		let k = 0;
		let was: number | null = null;
		for (let ms = 0; ms <= spacing * 40_000; ms += FRAME) {
			while (ms >= (k * spacing + delay + jitter * late[k % late.length]) * 1000) {
				const s = k++ * spacing;
				engine.push(pairs ? [fix(s - spacing / 2), fix(s)] : [fix(s)], T0 + ms);
			}
			const step = engine.step(T0 + ms);
			if (!step || ms % 500) continue;
			const m = north(step.sample.latitude);
			if (was !== null && ms > spacing * 15_000) out.push((m - was) / 0.5 / v);
			was = m;
		}
		return out;
	}

	const cases = [4, 10, 25, 50, 110].flatMap((kmh) =>
		[1, 2, 5].flatMap((spacing) =>
			[false, true].flatMap((pairs) => [0, 0.3].map((jitter) => [kmh, spacing, pairs, jitter]))
		)
	) as [number, number, boolean, number][];

	it.each(cases)(
		'%i km/h every %i s (pairs: %s, %s s of jitter): on screen within a quarter',
		(kmh, spacing, pairs, jitter) => {
			const r = ratios(kmh, spacing, pairs, jitter);
			expect(r.length).toBeGreaterThan(40);
			expect(Math.min(...r)).toBeGreaterThan(0.75);
			expect(Math.max(...r)).toBeLessThan(1.25);
		}
	);

	/** Per half second on screen over driven at 27 km/h, a fix a second, two seconds an update. */
	function paced(records: (s: number) => FollowFix[], way?: [number, number][], kmh?: number[]) {
		const engine = new FollowEngine();
		if (way) engine.setWay(way, kmh);
		const out: number[] = [];
		let s = 0;
		let was: number | null = null;
		for (let ms = 0; ms <= 60_000; ms += FRAME) {
			while (ms >= s * 1000 + 1200) {
				engine.push([...records(s), ...records(s + 1)], T0 + ms);
				s += 2;
			}
			const step = engine.step(T0 + ms);
			if (!step || ms % 500) continue;
			const m = north(step.sample.latitude);
			if (was !== null && ms > 15_000) out.push((m - was) / 0.5 / 7.5);
			was = m;
		}
		return out;
	}
	const slow = (s: number) => at(s, 7.5 * s, 7.5);

	// A tracker writes the next place 10 ms after most records, already a record ahead.
	it('holds with a second record that is already at the next place', () => {
		const r = paced((s) =>
			[0, 2, 3, 6].includes(s % 7) ? [slow(s), { ...slow(s + 1), ts: T0 + s * 1000 + 10 }] : [slow(s)]
		);
		expect(Math.min(...r)).toBeGreaterThan(0.75);
		expect(Math.max(...r)).toBeLessThan(1.25);
	});

	it('holds where the forecast slows and the device does not', () => {
		const north0 = (m: number): [number, number] => [8, 47 + m / M];
		// Every 60 m, 30 m that earlier drives crept over.
		const way = Array.from({ length: 21 }, (_, i) => north0(30 * i));
		const r = paced(
			(s) => [slow(s)],
			way,
			way.slice(1).map((_, i) => (i % 2 ? 3 : 30))
		);
		expect(Math.min(...r)).toBeGreaterThan(0.75);
		expect(Math.max(...r)).toBeLessThan(1.25);
	});

	it.each([1, 2, 5])('also where each fix arrives 1.2 s late, every %i s', (spacing) => {
		const r = ratios(80, spacing, false, 0, 1.2);
		expect(Math.min(...r)).toBeGreaterThan(0.95);
		expect(Math.max(...r)).toBeLessThan(1.05);
	});
});

describe('FollowEngine course', () => {
	// 0.0001 deg of latitude is about 11 m.
	const fix = (s: number, lat: number, speed = 0) => ({
		ts: T0 + s * 1000,
		lat,
		lng: 8,
		course: 90,
		speed
	});
	const course = (...fixes: ReturnType<typeof fix>[]) => {
		const e = new FollowEngine();
		for (const f of fixes) e.push(f, f.ts);
		return e.step(fixes.at(-1)!.ts)!.sample.course;
	};

	it('is withheld from one fix, and from scatter around a place', () => {
		expect(course(fix(0, 47))).toBeUndefined();
		expect(course(fix(0, 47), fix(1, 47.00001), fix(2, 47, 5.2))).toBeUndefined();
	});

	it('is given once 25 m are covered', () => {
		expect(course(fix(0, 47), fix(1, 47.0002))).toBeUndefined();
		expect(course(fix(0, 47), fix(1, 47.0003))).toBeDefined();
	});

	it('is withheld once nothing has moved for 30 s', () => {
		expect(course(fix(0, 47), fix(1, 47.0003), fix(40, 47.0003))).toBeUndefined();
	});
});

describe('followFixes', () => {
	it('takes knots, and leaves out what has no time or place', () => {
		const p = { latitude: 47, longitude: 8, fixTime: new Date(T0).toISOString(), speed: 10 };
		expect(
			followFixes([p, { ...p, fixTime: undefined }, { ...p, latitude: 0, longitude: 0 }])
		).toEqual([{ ts: T0, lat: 47, lng: 8, course: undefined, speed: 18.52 }]);
	});
});
