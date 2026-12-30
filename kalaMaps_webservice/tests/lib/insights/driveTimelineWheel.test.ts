import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import DriveTimeline from '$lib/components/insights/DriveTimeline.svelte';

/** Where one wheel event over the middle of the strip leaves it, from scrollLeft 500. */
async function panned(init: WheelEventInit): Promise<number> {
	const { container, unmount } = render(DriveTimeline, {
		props: { days: [], today: '2026-01-01', from: '2026-01-01', to: '2026-01-01' }
	});
	const strip = container.querySelector('.tl-scroll')!;
	// jsdom has no layout: give the strip a width and a scroll position.
	Object.defineProperties(strip, {
		clientWidth: { value: 300 },
		scrollWidth: { value: 2000 },
		scrollLeft: { value: 500, writable: true }
	});
	// The component scrolls to its selection after mounting; start from 500 after that.
	await new Promise((done) => setTimeout(done));
	strip.scrollLeft = 500;
	await fireEvent.wheel(strip, init);
	const left = strip.scrollLeft;
	unmount();
	return left;
}

describe('DriveTimeline wheel pan', () => {
	it('pans a Chrome notch by its pixels', async () => {
		expect(await panned({ deltaMode: 0, deltaY: 100 })).toBe(600);
	});

	it('pans a Firefox notch of 3 lines by 120 px', async () => {
		expect(await panned({ deltaMode: 1, deltaY: 3 })).toBe(620);
	});

	it('pans a page by the strip width', async () => {
		expect(await panned({ deltaMode: 2, deltaY: -1 })).toBe(200);
	});
});
