import { describe, it, expect } from 'vitest';
import { chevronConfig, TrackChevronLayer } from '$lib/utils/chevronLayer';

describe('TrackChevronLayer', () => {
	const layer = new TrackChevronLayer({ ...chevronConfig('c', { data: [] }) });

	it('is never picked, so a tap reaches the line', () => {
		expect(chevronConfig('c', { data: [] }).pickable).toBe(false);
	});

	it('computes again for a whole zoom step, not for a pan', () => {
		const viewport = { zoom: 12.2 };
		layer.context = { viewport } as never;
		layer.state = { zoom: 12, chevrons: [], ends: [] };
		const moved = () =>
			layer.shouldUpdateState({
				changeFlags: { propsOrDataChanged: false, viewportChanged: true }
			} as never);
		expect(moved()).toBe(false);
		viewport.zoom = 13.1;
		expect(moved()).toBe(true);
	});
});
