import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPace, JUDGED, rememberedSlow, WINDOWS } from '$lib/utils/fogPace';

/** What a pace says for pictures that follow each other by these intervals, ms. */
function verdicts(intervals: number[], pace = createPace()) {
	let now = 1000;
	const said = [pace.picture(now)];
	for (const ms of intervals) said.push(pace.picture((now += ms)));
	return said.filter((v) => v !== null);
}
const steady = (ms: number, n = JUDGED) => new Array<number>(n).fill(ms);

describe('createPace', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.restoreAllMocks();
		vi.spyOn(console, 'info').mockImplementation(() => {});
	});

	it('says after the judged intervals, once, that 60 pictures a second keep up', () => {
		expect(verdicts(steady(16.7, JUDGED - 1))).toEqual([]);
		expect(verdicts(steady(16.7, 3 * JUDGED))).toEqual([true]);
		expect(rememberedSlow()).toBe(false);
		expect(console.info).not.toHaveBeenCalled();
	});

	it('takes three slow windows in a row, then says so, with their medians', () => {
		expect(verdicts(steady(33.3, WINDOWS * JUDGED - 1))).toEqual([]);
		expect(rememberedSlow()).toBe(false);
		expect(verdicts(steady(33.3, WINDOWS * JUDGED))).toEqual([false]);
		expect(rememberedSlow()).toBe(true);
		expect(console.info).toHaveBeenCalledExactlyOnceWith(
			'fog: flat from now on, median ms between pictures 33.3, 33.3, 33.3'
		);
	});

	it('ends the judging at the first window that keeps up', () => {
		const load = steady(33.3, (WINDOWS - 1) * JUDGED);
		const later = steady(33.3, WINDOWS * JUDGED);
		expect(verdicts([...load, ...steady(16.7), ...later])).toEqual([true]);
		expect(rememberedSlow()).toBe(false);
	});

	it('does not count single hitches', () => {
		expect(verdicts(steady(16.7).map((ms, i) => (i % 5 ? ms : 300)))).toEqual([true]);
	});

	it('does not count what passes between two movements', () => {
		const pace = createPace();
		const half = steady(16.7, JUDGED / 2);
		expect(verdicts(half, pace)).toEqual([]);
		// 20 s on, after a rest: half the intervals are in, and that gap is none of them.
		pace.rest();
		let now = 20_000;
		const said = [now, ...half.map((ms) => (now += ms))].map((t) => pace.picture(t));
		expect(said.filter((v) => v !== null)).toEqual([true]);
		expect(said.at(-1)).toBe(true);
	});

	it('forgets after a day and works without localStorage', () => {
		vi.useFakeTimers();
		verdicts(steady(33.3, WINDOWS * JUDGED));
		vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 1000);
		expect(rememberedSlow()).toBe(true);
		vi.advanceTimersByTime(2000);
		expect(rememberedSlow()).toBe(false);
		vi.useRealTimers();
		for (const of of ['getItem', 'setItem'] as const) {
			vi.spyOn(Storage.prototype, of).mockImplementation(() => {
				throw new Error('denied');
			});
		}
		expect(rememberedSlow()).toBe(false);
		expect(verdicts(steady(33.3, WINDOWS * JUDGED))).toEqual([false]);
	});
});
