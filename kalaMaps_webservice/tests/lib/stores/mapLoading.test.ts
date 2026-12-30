import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { mapLoading, setLayerLoading } from '$lib/stores/mapLoading';

// The store keeps its own clock (loadGate), so the tests walk it rather than
// wait on it. Each case starts and ends with nothing loading.
describe('mapLoading', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('draws nothing for a load that ends inside the wait', () => {
		setLayerLoading('Heatmap', true);
		vi.advanceTimersByTime(200);
		expect(get(mapLoading).visible).toBe(false);
		setLayerLoading('Heatmap', false);
		vi.advanceTimersByTime(2000);
		expect(get(mapLoading).visible).toBe(false);
	});

	it('draws once the load has lasted the wait, and holds on after it ends', () => {
		setLayerLoading('Heatmap', true);
		vi.advanceTimersByTime(299);
		expect(get(mapLoading).visible).toBe(false);
		vi.advanceTimersByTime(1);
		expect(get(mapLoading)).toEqual({ visible: true, names: ['Heatmap'] });
		setLayerLoading('Heatmap', false);
		vi.advanceTimersByTime(399);
		// Still up through the hold, and still naming what it was loading.
		expect(get(mapLoading)).toEqual({ visible: true, names: ['Heatmap'] });
		vi.advanceTimersByTime(1);
		expect(get(mapLoading)).toEqual({ visible: false, names: [] });
	});

	it('names every layer loading at once', () => {
		setLayerLoading('Heatmap', true);
		setLayerLoading('Traffic', true);
		vi.advanceTimersByTime(300);
		expect(get(mapLoading)).toEqual({ visible: true, names: ['Heatmap', 'Traffic'] });
		setLayerLoading('Traffic', false);
		setLayerLoading('Heatmap', false);
		vi.advanceTimersByTime(1000);
		expect(get(mapLoading).visible).toBe(false);
	});

	it('takes a repeated report of the same state as no report', () => {
		setLayerLoading('Passes', true);
		setLayerLoading('Passes', true);
		vi.advanceTimersByTime(300);
		expect(get(mapLoading)).toEqual({ visible: true, names: ['Passes'] });
		setLayerLoading('Passes', false);
		setLayerLoading('Passes', false);
		vi.advanceTimersByTime(1000);
		expect(get(mapLoading).visible).toBe(false);
	});

	it('keeps the indicator up while a load it is drawing stops and starts again', () => {
		setLayerLoading('Traffic', true);
		vi.advanceTimersByTime(300);
		setLayerLoading('Traffic', false);
		vi.advanceTimersByTime(10);
		setLayerLoading('Traffic', true);
		vi.advanceTimersByTime(2000);
		expect(get(mapLoading)).toEqual({ visible: true, names: ['Traffic'] });
		setLayerLoading('Traffic', false);
		vi.advanceTimersByTime(1000);
		expect(get(mapLoading).visible).toBe(false);
	});
});