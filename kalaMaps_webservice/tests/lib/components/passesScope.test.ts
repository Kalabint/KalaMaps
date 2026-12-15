import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createScopeDebouncer } from '$lib/components/passes/passesScope';

// The Passes query's device scope: ticking several DevicePanel checkboxes in a
// row must not fire a query per tick. One commit per settled selection.
const one = { serverId: 'trc', deviceId: 1 };
const two = { serverId: 'osm', deviceId: 2 };

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('passes scope debouncer', () => {
	it('a burst of ticks commits one scope, the last selection winning', () => {
		const commit = vi.fn();
		const debouncer = createScopeDebouncer(commit);
		debouncer.push([one]);
		vi.advanceTimersByTime(100);
		debouncer.push([one, two]);
		vi.advanceTimersByTime(299);
		expect(commit).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(commit).toHaveBeenCalledTimes(1);
		expect(commit).toHaveBeenCalledWith('trc:1,osm:2');
	});

	it('an emptied selection commits as an empty scope', () => {
		const commit = vi.fn();
		const debouncer = createScopeDebouncer(commit);
		debouncer.push([one]);
		debouncer.push([]);
		vi.advanceTimersByTime(300);
		expect(commit).toHaveBeenCalledTimes(1);
		expect(commit).toHaveBeenCalledWith('');
	});

	it('a later burst commits again', () => {
		const commit = vi.fn();
		const debouncer = createScopeDebouncer(commit);
		debouncer.push([one]);
		vi.advanceTimersByTime(300);
		debouncer.push([two]);
		vi.advanceTimersByTime(300);
		expect(commit.mock.calls.map((c) => c[0])).toEqual(['trc:1', 'osm:2']);
	});

	it('cancel drops a pending commit', () => {
		const commit = vi.fn();
		const debouncer = createScopeDebouncer(commit);
		debouncer.push([one]);
		debouncer.cancel();
		vi.advanceTimersByTime(1000);
		expect(commit).not.toHaveBeenCalled();
	});
});