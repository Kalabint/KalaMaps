import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import FlyByPanel from '$lib/components/insights/FlyByPanel.svelte';
import type { Corridor } from '$lib/components/insights/flyby';

beforeAll(() => {
	// jsdom has no canvas; the zoom needs none.
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
});
afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** The span after one wheel event over a 4 km window, as a share of the span before. */
async function zoomFactor(init: WheelEventInit): Promise<number> {
	const { container, unmount } = render(FlyByPanel, {
		props: { corridor: { routeKm: 100 } as Corridor, positionKm: null, view: [20, 24] }
	});
	const canvas = container.querySelector('canvas')!;
	await fireEvent.wheel(canvas, init);
	const [a, b] = canvas.dataset.viewKm!.split(',').map(Number);
	unmount();
	return (b - a) / 4;
}

describe('FlyByPanel wheel zoom', () => {
	it('zooms a Chrome notch by exp(100 * 0.0015)', async () => {
		expect(await zoomFactor({ deltaMode: 0, deltaY: 100 })).toBeCloseTo(Math.exp(0.15), 9);
	});

	it('zooms a Firefox notch of 3 lines about as far as a Chrome notch', async () => {
		const chrome = await zoomFactor({ deltaMode: 0, deltaY: 100 });
		const firefox = await zoomFactor({ deltaMode: 1, deltaY: 3 });
		expect(Math.abs(firefox - chrome)).toBeLessThan(0.05);
	});
});
