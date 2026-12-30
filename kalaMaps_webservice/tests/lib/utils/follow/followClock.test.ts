import { describe, it, expect } from 'vitest';
import { FollowEngine, type FollowFix } from '$lib/utils/follow/followEngine';

// A car running north at 20 m/s, watched at 60 frames a second against a set clock.
const M = 111_195;
const V = 20;
const T0 = 1_700_000_000_000;
const FRAME = 1000 / 60;

interface Feed {
	/** Fixes a delivery, one a second. */
	batch: number;
	/** ms from the newest fix of a delivery to its arrival. */
	late?: number;
	/** How far the device's clock is ahead of ours, ms. */
	ahead?: number;
	/** No fix after this many seconds. */
	stopS?: number;
}

/** A fix at s seconds of driving. */
const fix = (s: number, ahead: number): FollowFix => ({
	ts: T0 + s * 1000 + ahead,
	lat: 47 + (V * s) / M,
	lng: 8,
	speed: V * 3.6,
	course: 0
});

function run({ batch, late = 0, ahead = 0, stopS = Infinity }: Feed, seconds = 120) {
	const engine = new FollowEngine();
	const frames: { s: number; at: number; newest: number; behind: number }[] = [];
	let sent = 0;
	let newest = 0;
	for (let ms = 0; ms <= seconds * 1000; ms += FRAME) {
		const s = ms / 1000;
		while (sent + batch - 1 <= stopS && s * 1000 >= (sent + batch - 1) * 1000 + late) {
			const fixes = Array.from({ length: batch }, (_, i) => fix(sent + i, ahead));
			engine.push(fixes, T0 + ms);
			sent += batch;
			newest = sent - 1;
		}
		const step = engine.step(T0 + ms);
		if (!step) continue;
		const at = ((step.sample.latitude - 47) * M) / V; // the second the sample shows
		expect((step.ts - T0 - ahead) / 1000).toBeCloseTo(at, 3);
		frames.push({ s, at, newest, behind: s - at });
	}
	return frames;
}

/** Never backwards, never past the newest fix, and from `from` s on the driven speed. */
function check(frames: ReturnType<typeof run>, from: number, to = Infinity) {
	let worst = 0;
	for (let i = 1; i < frames.length; i++) {
		const a = frames[i - 1];
		const b = frames[i];
		expect(b.at).toBeGreaterThanOrEqual(a.at - 1e-6);
		expect(b.at).toBeLessThanOrEqual(b.newest + 1e-6);
		if (b.s < from || b.s > to) continue;
		// Over a second, as the eye takes it.
		const back = frames[i - 60];
		if (back && back.s >= from)
			worst = Math.max(worst, Math.abs((b.at - back.at) / (b.s - back.s) - 1));
	}
	expect(worst).toBeLessThanOrEqual(0.25);
	return frames.filter((f) => f.s <= to).at(-1)!.behind;
}

describe('a followed vehicle, against the clock of its feed', () => {
	it('a fix a second, on time', () => {
		const behind = check(run({ batch: 1 }), 10);
		expect(behind).toBeGreaterThan(0.9);
		expect(behind).toBeLessThan(1.5);
		console.info('a fix a second: behind', behind.toFixed(2), 's');
	});

	it('five a batch every 5 s', () => {
		const behind = check(run({ batch: 5 }), 20);
		expect(behind).toBeLessThan(6);
		console.info('five every 5 s: behind', behind.toFixed(2), 's');
	});

	it('a batch every 10 s that is 3 s late', () => {
		const behind = check(run({ batch: 10, late: 3000 }), 40);
		expect(behind).toBeLessThan(15);
		console.info('ten every 10 s, 3 s late: behind', behind.toFixed(2), 's');
	});

	it('a device clock 4 minutes ahead', () => {
		const behind = check(run({ batch: 5, ahead: 240_000 }), 20);
		expect(behind).toBeLessThan(6);
		console.info('clock 4 min ahead: behind', behind.toFixed(2), 's');
	});

	it('a stream that stops: the vehicle comes to rest on the newest fix', () => {
		const frames = run({ batch: 5, stopS: 60 });
		check(frames, 20, 55);
		const end = frames.at(-1)!;
		expect(end.at).toBeCloseTo(end.newest, 6);
		expect(end.newest).toBe(59);
		console.info('stopped stream: rests', (end.newest - end.at).toFixed(2), 's short');
	});

	/** Fed for 10 s, watched; the metres of each frame from `fromMs` to `toMs`. */
	function after(fromMs: number, toMs: number, then: (engine: FollowEngine) => void, idle = true) {
		const engine = new FollowEngine();
		for (let s = 0; s <= 10; s++) engine.push(fix(s, 0), T0 + s * 1000);
		let was = engine.step(T0 + 10_000)!.sample.latitude;
		for (let ms = 10_000; idle && ms < fromMs; ms += FRAME)
			was = engine.step(T0 + ms)!.sample.latitude;
		then(engine);
		const metres: number[] = [];
		for (let ms = fromMs; ms <= toMs; ms += FRAME) {
			const lat = engine.step(T0 + ms)!.sample.latitude;
			metres.push((lat - was) * M);
			was = lat;
		}
		return { metres, at: ((was - 47) * M) / V };
	}

	// 1.4 km to make up in about 2 s: some 12 m a frame, never the whole way in one.
	it.each([
		['a silent feed is back', true, (e: FollowEngine) => e.push(fix(80, 0), T0 + 80_000)],
		[
			'the page was hidden and the fixes came in meanwhile',
			false,
			(e: FollowEngine) => {
				for (let s = 11; s <= 80; s++) e.push(fix(s, 0), T0 + s * 1000);
			}
		]
	])('runs after the vehicle, on its way, when %s', (_, idle, then) => {
		const { metres, at } = after(80_000, 84_000, then, idle);
		expect(Math.max(...metres)).toBeLessThan(25);
		expect(Math.min(...metres)).toBeGreaterThanOrEqual(0);
		expect(at).toBeGreaterThan(75);
	});

	it.each([
		['two batches at once', [11, 20, 21, 30], 30_000],
		['a batch 20 s late', [11, 40], 40_000]
	])('does not jump at %s', (_, ranges, atMs) => {
		const { metres } = after(atMs, atMs + 5000, (e) => {
			for (let i = 0; i < ranges.length; i += 2) {
				const [from, to] = [ranges[i], ranges[i + 1]];
				e.push(
					Array.from({ length: to - from + 1 }, (_, k) => fix(from + k, 0)),
					T0 + atMs
				);
			}
		});
		expect(Math.max(...metres)).toBeLessThan(25);
		expect(Math.min(...metres)).toBeGreaterThanOrEqual(0);
	});

	it('moves across, not at once, where the clock has to start over', () => {
		// A backlog: two minutes of driving delivered 5 s after the last fix.
		const { metres, at } = after(15_000, 19_000, (e) => e.push(fix(130, 0), T0 + 15_000));
		expect(Math.max(...metres)).toBeLessThan(25);
		expect(at).toBeCloseTo(130, 1);
	});

	it('starts over when the device clock is set back', () => {
		const engine = new FollowEngine();
		for (let s = 0; s <= 5; s++) engine.push(fix(s, 240_000), T0 + s * 1000);
		engine.push(fix(6, 0), T0 + 6000);
		expect(engine.step(T0 + 6000)!.ts).toBe(T0 + 6000);
	});

	it('takes the newest fix alone when a follow starts, and names what is ahead', () => {
		const engine = new FollowEngine();
		engine.push([fix(0, 0), fix(1, 0), fix(2, 0)], T0 + 2000);
		expect(engine.step(T0 + 2000)!.ts).toBe(T0 + 2000);
		engine.push([fix(3, 0), fix(4, 0)], T0 + 4000);
		const step = engine.step(T0 + 4000)!;
		expect(step.passedTs).toBe(T0 + 2000);
		expect(step.ahead.map((f) => f.ts)).toEqual([T0 + 3000, T0 + 4000]);
	});

	it('counts a fix when the vehicle reaches it, not when a batch arrives', () => {
		const engine = new FollowEngine();
		engine.push(fix(0, 0), T0);
		engine.step(T0);
		engine.push([1, 2, 3, 4, 5].map((s) => fix(s, 0)), T0 + 5000);
		expect(engine.step(T0 + 5000)!.crossed).toBe(0);
		let crossed = 0;
		for (let ms = 5000; ms <= 7000; ms += FRAME) crossed += engine.step(T0 + ms)!.crossed;
		expect(crossed).toBeGreaterThanOrEqual(1);
		expect(crossed).toBeLessThanOrEqual(2);
	});

	it('draws no way from a place days old to the first live fix, and is there in a moment', () => {
		const engine = new FollowEngine();
		const stored = { ts: T0 - 3 * 86_400_000, lat: 46, lng: 7 };
		engine.push(stored, T0);
		expect(engine.step(T0)!.sample.latitude).toBe(46);
		engine.push(fix(2, 0), T0 + 2000);
		let step = engine.step(T0 + 2000 + FRAME)!;
		expect(step.crossed).toBe(0);
		for (let t = 2 * FRAME; t <= 3000; t += FRAME) {
			step = engine.step(T0 + 2000 + t)!;
			expect(step.crossed).toBe(0);
		}
		expect(step.sample.latitude).toBe(fix(2, 0).lat);
	});

});
