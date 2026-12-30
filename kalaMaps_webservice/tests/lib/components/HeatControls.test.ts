import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import HeatControls from '$lib/components/insights/HeatControls.svelte';
import { HEAT_TUNING, type HeatStatus } from '$lib/utils/heatLayer';

const status: HeatStatus = {
	cached: 0,
	mb: 0,
	loading: 2,
	queued: 3,
	tiles: 0,
	tileMs: 0,
	last: null,
	lastMs: 0,
	rz: null,
	mapZoom: null
};

describe('HeatControls', () => {
	it('holds the tuning panel and nothing beside it, blocks loading or not', () => {
		const { container } = render(HeatControls, {
			props: { settings: structuredClone(HEAT_TUNING), status }
		});
		const roots = [...container.querySelectorAll('.heat-controls')];
		expect(roots).toHaveLength(1);
		expect(roots[0].firstElementChild?.textContent).toBe('Filter');
		expect(container.textContent).not.toMatch(/Loading \d+ blocks|your tracks/);
	});
});
