import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';

describe('createBurstDebounce with no max-wait', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('runs once, the wait after the last call, however long the burst', () => {
		const fn = vi.fn();
		const debounce = createBurstDebounce(fn, 300, Infinity);
		for (let i = 0; i < 20; i++) {
			debounce.schedule();
			vi.advanceTimersByTime(200);
		}
		expect(fn).not.toHaveBeenCalled();
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('drops the pending run on cancel', () => {
		const fn = vi.fn();
		const debounce = createBurstDebounce(fn, 300, Infinity);
		debounce.schedule();
		debounce.cancel();
		vi.advanceTimersByTime(1000);
		expect(fn).not.toHaveBeenCalled();
	});
});
