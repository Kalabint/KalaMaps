/**
 * A drive's video over time: which part of the way is reached at a moment. The
 * line grows by the time driven; a stand or a silence is cut to a short beat.
 * A review's video goes by its days instead. Pure functions.
 */
import { dayShare } from './calendar';
import type { WayPoint } from './track';

/** The line grows for this long, then the finished picture stands. Seconds. */
export const GROW_S = 10;
export const HOLD_S = 2;
export const VIDEO_S = GROW_S + HOLD_S;

/** A stand or silence shows this long at most... */
const BEAT_S = 0.35;
/** ...and all of them together no longer than this, however many there are. */
const BEATS_S = 2.5;
/** Under this mean speed over the ground between two fixes nothing is being driven. */
const REST_KMH = 3;
/** Fixes further apart than this say nothing of the speed during a rest. */
const SILENT_S = 120;
/** The speed shown is the mean over this much video either side, or its digits flicker. */
const SPEED_S = 0.15;

interface Step {
	/** Seconds of video at which it begins, and how long it lasts. */
	at: number;
	dur: number;
	way0: number;
	way1: number;
	/** null where it was not measured. */
	kmh: number | null;
}

export interface Timeline {
	steps: Step[];
	/** The way at the drawn line's two ends, metres. */
	from: number;
	to: number;
}

export interface Moment {
	/** Metres of way the line has reached. */
	way: number;
	/** The share of the drawn way, 0 to 1. */
	share: number;
	/** km/h at the head; null during a silence. */
	kmh: number | null;
}

interface Leg {
	s: number;
	way0: number;
	way1: number;
	rest: boolean;
	kmh: number | null;
}

/** From fix to fix, and across each gap between runs; neighbouring rests as one. */
function legsOf(runs: readonly (readonly WayPoint[])[]): Leg[] {
	const legs: Leg[] = [];
	const add = (a: WayPoint, b: WayPoint, gap: boolean) => {
		const s = Math.max((b.ts - a.ts) / 1000, 0);
		const rest = gap || !(((b.way - a.way) / s) * 3.6 >= REST_KMH);
		// A stand reads what it stood at, not the braking into it.
		const speed = rest ? Math.min(a.speed, b.speed) : (a.speed + b.speed) / 2;
		const kmh = gap || (rest && s > SILENT_S) ? null : speed;
		const last = legs[legs.length - 1];
		if (!rest || !last?.rest) {
			legs.push({ s, way0: a.way, way1: b.way, rest, kmh });
			return;
		}
		last.kmh = last.kmh === null || kmh === null ? null : Math.min(last.kmh, kmh);
		last.s += s;
		last.way1 = b.way;
	};
	runs.forEach((run, k) => {
		if (k) add(runs[k - 1][runs[k - 1].length - 1], run[0], true);
		for (let i = 1; i < run.length; i++) add(run[i - 1], run[i], false);
	});
	return legs;
}

export function timelineOf(runs: readonly (readonly WayPoint[])[]): Timeline {
	const legs = legsOf(runs);
	// The video neither opens nor closes on a stand.
	while (legs[0]?.rest && legs.some((l) => !l.rest)) legs.shift();
	while (legs[legs.length - 1]?.rest && legs.some((l) => !l.rest)) legs.pop();

	const moving = legs.reduce((t, l) => (l.rest ? t : t + l.s), 0);
	const all = legs.reduce((t, l) => t + l.s, 0);
	const beat = Math.min(BEAT_S, BEATS_S / Math.max(1, legs.filter((l) => l.rest).length));
	const beats = legs.map((l) => (l.rest && moving ? Math.min(beat, (l.s / moving) * GROW_S) : 0));
	const left = GROW_S - beats.reduce((a, b) => a + b, 0);

	let at = 0;
	const steps = legs.map((l, i) => {
		const dur = !moving
			? GROW_S * (all ? l.s / all : 1 / legs.length)
			: l.rest
				? beats[i]
				: (l.s / moving) * left;
		const step = { at, dur, way0: l.way0, way1: l.way1, kmh: l.kmh };
		at += dur;
		return step;
	});
	const end = runs[runs.length - 1];
	return { steps, from: runs[0]?.[0].way ?? 0, to: end?.[end.length - 1].way ?? 0 };
}

/** The step running at `s`; steps of no length are passed over. */
function indexAt(steps: readonly { at: number }[], s: number): number {
	let lo = 0;
	let hi = steps.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (steps[mid].at <= s) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** What is reached `s` seconds into the video; null without a line. */
export function reachedAt({ steps, from, to }: Timeline, s: number): Moment | null {
	if (!steps.length) return null;
	const t = Math.max(0, Math.min(GROW_S, s));
	const i = indexAt(steps, t);
	const now = steps[i];
	const f = t >= GROW_S || !now.dur ? 1 : Math.min(1, (t - now.at) / now.dur);
	const way = t >= GROW_S ? to : now.way0 + (now.way1 - now.way0) * f;
	const share = to > from ? (way - from) / (to - from) : t / GROW_S;

	let sum = 0;
	let time = 0;
	for (let k = indexAt(steps, t - SPEED_S); k < steps.length; k++) {
		const step = steps[k];
		if (step.at >= t + SPEED_S) break;
		const d = Math.min(t + SPEED_S, step.at + step.dur) - Math.max(t - SPEED_S, step.at);
		if (step.kmh === null || d <= 0) continue;
		sum += step.kmh * d;
		time += d;
	}
	const kmh = now.kmh === null ? null : time ? sum / time : now.kmh;
	return { way, share, kmh };
}

/** The large figure on its way up to `value`, with the same decimals. */
export function countUp(value: string, share: number): string {
	const end = Number(value);
	if (!Number.isFinite(end)) return value;
	return (end * share).toFixed(value.split('.')[1]?.length ?? 0);
}

/** A day without distance passes in this; one with it takes longer the longer it was. */
const IDLE_DAY = 0.09;
const DRIVEN_DAY = 0.16;
const LONG_DAY = 0.9;

export interface DayStep {
	day: string;
	/** Seconds of video at which it begins, and how long it lasts. */
	at: number;
	dur: number;
	/** Metres driven on the days before it, and on it. */
	before: number;
	m: number;
}

/**
 * The days of a review's video, GROW_S together. `longestM` is longestDayM of the
 * period. Over the whole record the steps are months, with their knee.
 */
export function dayTimeline(
	days: readonly string[],
	metres: ReadonlyMap<string, number>,
	longestM: number,
	knee?: number
): DayStep[] {
	const driven = days.map((day) => metres.get(day) ?? 0);
	const weights = driven.map((m) =>
		m > 0 ? DRIVEN_DAY + LONG_DAY * dayShare(m, longestM, knee) : IDLE_DAY
	);
	const total = weights.reduce((a, b) => a + b, 0);
	let at = 0;
	let before = 0;
	return days.map((day, i) => {
		const step = { day, at, dur: (weights[i] / total) * GROW_S, before, m: driven[i] };
		at += step.dur;
		before += step.m;
		return step;
	});
}

/** The day running `s` seconds into the video and the share of it that has passed. */
export function dayAt(steps: readonly DayStep[], s: number): { i: number; f: number } {
	const i = indexAt(steps, s);
	return { i, f: Math.max(0, Math.min(1, (s - steps[i].at) / steps[i].dur)) };
}
