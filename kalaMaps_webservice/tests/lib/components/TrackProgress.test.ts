import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import TrackProgress from '$lib/components/insights/TrackProgress.svelte';
import { NO_TRACK } from '$lib/utils/flybyCorridor';

const show = (...km: number[]) => {
	const { container } = render(TrackProgress, { trail: km.map((k) => ({ km: k })) });
	const bar = container.querySelector('progress')!;
	return { bar, text: container.textContent!.replace(/\s+/g, ' ').trim() };
};

describe('TrackProgress', () => {
	it('shows the distance driven since the first fix, labelled', () => {
		const { bar, text } = show(10, 10.05, 10.12);
		expect(bar.value).toBeCloseTo(120, 6);
		expect(bar.max).toBe(200);
		expect(bar.getAttribute('aria-label')).toBeTruthy();
		expect(text).toBe(`${NO_TRACK} 120 / 200 m`);
	});

	it('shows a figure given to it instead', () => {
		const { container } = render(TrackProgress, { trail: [{ km: 0 }, { km: 1 }], metres: 80 });
		expect(container.querySelector('progress')!.value).toBe(80);
	});

	it.each([
		['an empty trail', [], 0],
		['a last fix behind the first', [1, 0.9], 0],
		['more than enough track', [0, 0.5], 200]
	])('clamps %s', (_, km, metres) => {
		const { bar, text } = show(...(km as number[]));
		expect(bar.value).toBe(metres);
		expect(text).toContain(`${metres} / 200 m`);
	});
});
