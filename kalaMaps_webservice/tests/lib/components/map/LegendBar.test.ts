import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import LegendBar from '$lib/components/map/LegendBar.svelte';
import { SPEED_SCALE_KMH } from '$lib/utils/colormap';

describe('LegendBar', () => {
	it('is the fixed speed scale without props', () => {
		const { container } = render(LegendBar);
		expect(container.querySelector('.lg-labels')!.textContent).toBe(`0${SPEED_SCALE_KMH}+ km/h`);
		expect(container.querySelector<HTMLElement>('.lg-bar')!.style.background).toContain(
			'linear-gradient'
		);
	});

	it('shows the ends it is given', () => {
		const { container } = render(LegendBar, { minLabel: '0 min', maxLabel: '30 min' });
		expect(container.querySelector('.lg-labels')!.textContent).toBe('0 min30 min');
	});
});
