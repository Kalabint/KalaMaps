import { describe, it, expect } from 'vitest';
import {
	createPlayback,
	LAG_MAX_MS,
	LAG_MIN_MS,
	CATCHUP_RATE,
	type PlaybackFix
} from '$lib/utils/flybyPlayback';

const T0 = 1_700_000_000_000;
const FRAME_MS = 16;
const KMH = 90;
/** km per local ms at the constant test speed */
const KM_PER_MS = KMH / 3_600_000;

interface Stream {
	hz: number;
	seconds: number;
	/** Fixes are delivered together at multiples of this many ms (0 = as taken). */
	burstMs?: number;
	/** Device clock seconds per real second. */
	clock?: number;
	/** Local ms ranges in which no fix is taken. */
	gaps?: [number, number][];
	/** x(g) for the fix taken at local ms g; default constant speed. */
	xAt?: (g: number) => number;
}

/** Plays the stream through a Playback; one sample per frame. */
function run(s: Stream) {
	const clock = s.clock ?? 1;
	const xAt = s.xAt ?? ((g) => g * KM_PER_MS);
	const fixes: { g: number; arrive: number; fix: PlaybackFix }[] = [];
	for (let g = 0; g <= s.seconds * 1000; g += 1000 / s.hz) {
		if (s.gaps?.some(([a, b]) => g >= a && g < b)) continue;
		const arrive = s.burstMs ? Math.ceil(g / s.burstMs) * s.burstMs : g;
		fixes.push({ g, arrive, fix: { t: T0 + g * clock, x: xAt(g), kmh: KMH } });
	}
	fixes.sort((p, q) => p.arrive - q.arrive);
	const pb = createPlayback();
	const out: { now: number; x: number; lag: number }[] = [];
	let k = 0;
	for (let now = 0; now <= s.seconds * 1000; now += FRAME_MS) {
		while (k < fixes.length && fixes[k].arrive <= now) pb.push(fixes[k++].fix, 1000 + fixes[k - 1].arrive);
		const smp = pb.sample(1000 + now);
		if (smp) out.push({ now, x: smp.x, lag: smp.lagMs });
	}
	return { out, pb };
}

function steps(out: { now: number; x: number }[], fromMs: number) {
	const d: number[] = [];
	for (let i = 1; i < out.length; i++) if (out[i].now >= fromMs) d.push(out[i].x - out[i - 1].x);
	return d;
}

function expectSmooth(out: { now: number; x: number; lag: number }[], warmMs: number) {
	const d = steps(out, warmMs);
	const mean = d.reduce((m, v) => m + v, 0) / d.length;
	expect(mean).toBeGreaterThan(0);
	for (const v of d) {
		expect(v).toBeGreaterThanOrEqual(mean * 0.85);
		expect(v).toBeLessThanOrEqual(mean * 1.15);
	}
}

function expectBasics(out: { x: number; lag: number }[]) {
	for (let i = 1; i < out.length; i++) expect(out[i].x).toBeGreaterThanOrEqual(out[i - 1].x);
	for (const o of out.slice(1)) {
		expect(o.lag).toBeGreaterThanOrEqual(LAG_MIN_MS);
		expect(o.lag).toBeLessThanOrEqual(LAG_MAX_MS);
	}
}

describe('flybyPlayback', () => {
	it('10 Hz steady: glides at a constant rate', () => {
		const { out } = run({ hz: 10, seconds: 90 });
		expectBasics(out);
		expectSmooth(out, 30_000);
	});

	it('10 Hz arriving in 2 s bursts: still a constant rate', () => {
		const { out, pb } = run({ hz: 10, seconds: 120, burstMs: 2000 });
		expectBasics(out);
		expectSmooth(out, 40_000);
		expect(pb.lagMs).toBeGreaterThan(1800);
	});

	it('1 Hz', () => {
		const { out } = run({ hz: 1, seconds: 90 });
		expectBasics(out);
		expectSmooth(out, 30_000);
	});

	it('one fix per 5 s glides between them', () => {
		const { out, pb } = run({ hz: 0.2, seconds: 180 });
		expectBasics(out);
		expectSmooth(out, 60_000);
		expect(pb.lagMs).toBeGreaterThan(5000);
	});

	it('a device clock at 0.8x real time is fitted', () => {
		const { out, pb } = run({ hz: 2, seconds: 120, clock: 0.8 });
		expectBasics(out);
		expectSmooth(out, 50_000);
		expect(pb.model.b).toBeCloseTo(1.25, 2);
	});

	it('a 20 s gap: never backwards, resumes at no more than the catch-up rate', () => {
		const { out } = run({ hz: 1, seconds: 120, gaps: [[40_000, 60_000]] });
		expectBasics(out);
		const nominal = FRAME_MS * KM_PER_MS;
		// The cursor holds at the last fix before the gap, then resumes: no frame sprints.
		for (const v of steps(out, 0)) expect(v).toBeLessThanOrEqual(nominal * CATCHUP_RATE * 1.001);
		expectSmooth(out, 100_000);
	});

	it('a stop of 30 s at 0 km/h holds x, then the restart does not jump', () => {
		// 40 s driving, 30 s with x constant, then driving on.
		const xAt = (g: number) => {
			const s = g / 1000;
			if (s <= 40) return s * 1000 * KM_PER_MS;
			if (s <= 70) return 40_000 * KM_PER_MS;
			return (s - 30) * 1000 * KM_PER_MS;
		};
		const { out } = run({ hz: 1, seconds: 140, xAt });
		expectBasics(out);
		const nominal = FRAME_MS * KM_PER_MS;
		for (const v of steps(out, 0)) expect(v).toBeLessThanOrEqual(nominal * 1.0001);
		const plateau = out.filter((o) => o.now >= 55_000 && o.now <= 72_000);
		const flat = plateau.filter((o) => o.x === plateau[0].x);
		expect(flat.length).toBeGreaterThan(plateau.length / 2);
		expectSmooth(out, 110_000);
	});

	it('holds at the newest fix and never extrapolates when the stream stops', () => {
		const pb = createPlayback();
		pb.push({ t: T0, x: 0, kmh: 50 }, 0);
		pb.push({ t: T0 + 1000, x: 0.01, kmh: 50 }, 1000);
		let last = 0;
		for (let now = 1000; now < 30_000; now += FRAME_MS) last = pb.sample(now)!.x;
		expect(last).toBeCloseTo(0.01, 9);
		expect(pb.sample(31_000)!.settled).toBe(true);
	});

	it('seeded history is played through before the first live fix', () => {
		const pb = createPlayback();
		pb.seed([
			{ t: T0 - 4000, x: -0.04, kmh: 40 },
			{ t: T0 - 2000, x: -0.02, kmh: 40 }
		]);
		pb.push({ t: T0, x: 0, kmh: 40 }, 0);
		const s = pb.sample(10)!;
		expect(s.x).toBeLessThan(0);
		expect(s.x).toBeGreaterThanOrEqual(-0.04);
	});
});

describe('usual spacing', () => {
	const spacingOf = (times: number[]) => {
		const pb = createPlayback();
		for (const t of times) pb.push({ t, x: 0, kmh: 0 }, t);
		return pb.spacingMs;
	};

	it('is not learned from pairs, also where they are most of the gaps', () => {
		const pairs = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((s) => [s * 1000, s * 1000 + 20]);
		expect(spacingOf(pairs)).toBe(980);
		const triples = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((s) => [0, 20, 40].map((d) => s * 1000 + d));
		expect(spacingOf(triples)).toBe(960);
	});

	it('follows a feed that turns fast', () => {
		const slow = [0, 1, 2, 3, 4].map((s) => s * 1000);
		const fast = Array.from({ length: 20 }, (_, i) => 4000 + (i + 1) * 100);
		expect(spacingOf([...slow, ...fast])).toBe(100);
	});
});
