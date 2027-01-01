import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPace, JUDGED, rememberedSlow } from '$lib/utils/fogPace';

/** What a pace says for pictures that follow each other by these intervals, ms. */
function verdicts(intervals: number[], pace = createPace()) {
	let now = 1000;
	const said = [pace.picture(now)];
	for (const ms of intervals) said.push(pace.picture((now += ms)));
	return said.filter((v) => v !== null);
}
const steady = (ms: number, n = JUDGED) => new Array<number>(n).fill(ms);

describe('createPace', () => {
	beforeEach(() => localStorage.clear());

	it('says after the judged intervals, once, that 60 pictures a second keep up', () => {
		expect(verdicts(steady(16.7, JUDGED - 1))).toEqual([]);
		expect(verdicts(steady(16.7, 3 * JUDGED))).toEqual([true]);
		expect(rememberedSlow()).toBe(false);
	});

	it('says that 30 a second do not, and remembers it', () => {
		expect(verdicts(steady(33.3))).toEqual([false]);
		expect(rememberedSlow()).toBe(true);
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

	it('forgets with another version and works without localStorage', () => {
		localStorage.setItem('km_fog_slow', 'an earlier version');
		expect(rememberedSlow()).toBe(false);
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('denied');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('denied');
		});
		expect(rememberedSlow()).toBe(false);
		expect(verdicts(steady(33.3))).toEqual([false]);
		vi.restoreAllMocks();
	});
});
