import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import MapLoadingChip from '$lib/components/map/MapLoadingChip.svelte';
import { setLayerLoading } from '$lib/stores/mapLoading';

// The chip draws what the store says once the store has waited its out (the
// timings themselves are tested in utils/loadGate). Each case starts and ends
// with nothing loading, so the store's own state carries nothing over.
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('MapLoadingChip', () => {
	it('draws nothing while nothing loads', () => {
		const { queryByTestId } = render(MapLoadingChip);
		expect(queryByTestId('map-loading')).toBeNull();
	});

	it('names the layers loading once their load has lasted the wait', async () => {
		setLayerLoading('Heatmap', true);
		setLayerLoading('Traffic', true);
		const { getByTestId, queryByTestId } = render(MapLoadingChip);
		expect(queryByTestId('map-loading')).toBeNull();
		vi.advanceTimersByTime(300);
		await tick();
		expect(getByTestId('map-loading').textContent).toContain('Heatmap, Traffic');
		setLayerLoading('Traffic', false);
		setLayerLoading('Heatmap', false);
		vi.advanceTimersByTime(1000);
		await tick();
		expect(queryByTestId('map-loading')).toBeNull();
	});

	it('stays up for the hold after the load ends', async () => {
		setLayerLoading('Travel-time', true);
		const { getByTestId, queryByTestId } = render(MapLoadingChip);
		vi.advanceTimersByTime(300);
		await tick();
		setLayerLoading('Travel-time', false);
		vi.advanceTimersByTime(399);
		await tick();
		expect(getByTestId('map-loading').textContent).toContain('Travel-time');
		vi.advanceTimersByTime(1);
		await tick();
		expect(queryByTestId('map-loading')).toBeNull();
	});
});