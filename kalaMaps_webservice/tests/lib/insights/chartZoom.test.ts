import { describe, it, expect } from 'vitest';
import { chartZoom, clampWindow, type Win } from '$lib/components/insights/chartZoom';

/** A 1000 px plot from x 0 over an axis of 0..100. */
function chart(start: Win | null = null, following = false) {
	const state = { view: start, followed: [] as number[] };
	const zoom = chartZoom({
		plot: () => ({ left: 0, width: 1000 }),
		extent: () => [0, 100],
		view: () => state.view,
		set: (v) => (state.view = v),
		minSpan: 1,
		follow: () => (following ? (f) => state.followed.push(f) : null)
	});
	return { state, zoom };
}

const touch = (pointerId: number, clientX: number, timeStamp = 0) =>
	({
		pointerType: 'touch',
		pointerId,
		clientX,
		clientY: 0,
		timeStamp,
		currentTarget: {}
	}) as unknown as PointerEvent;

describe('clampWindow', () => {
	it('keeps a window inside the axis, and is none where it covers all', () => {
		expect(clampWindow(-5, 15, 0, 100)).toEqual([0, 20]);
		expect(clampWindow(90, 110, 0, 100)).toEqual([80, 100]);
		expect(clampWindow(0, 100, 0, 100)).toBeNull();
	});
});

describe('chartZoom', () => {
	it('zooms around the place under the pointer, no closer than minSpan', () => {
		const { state, zoom } = chart();
		zoom.zoomAt(0.5, 200);
		expect(state.view).toEqual([10, 60]);
		zoom.zoomAt(1e-6, 200);
		expect(state.view![1] - state.view![0]).toBeCloseTo(1, 9);
	});

	it('pinches around the fingers and pans with them', () => {
		const { state, zoom } = chart();
		zoom.down(touch(1, 400, 1000));
		expect(zoom.down(touch(2, 600, 1000))).toBe('pinch');
		// apart to twice the distance about x 500: half the axis, about 50
		expect(zoom.move(touch(1, 300))).toBe('pinch');
		zoom.move(touch(2, 700));
		expect(state.view![1] - state.view![0]).toBeCloseTo(50, 6);
		const [a] = state.view!;
		zoom.move(touch(1, 200));
		zoom.move(touch(2, 600));
		// both 100 px to the left: the window moves on
		expect(state.view![0]).toBeGreaterThan(a);
	});

	it('shows the whole on a double tap', () => {
		const { state, zoom } = chart([10, 20]);
		zoom.down(touch(1, 400, 1000));
		zoom.up(touch(1, 400));
		zoom.down(touch(2, 405, 1200));
		expect(state.view).toBeNull();
	});

	it('pans by dragging only a zoomed window that follows nothing', () => {
		const e = (clientX: number) =>
			({ pointerType: 'mouse', pointerId: 1, clientX, currentTarget: {} }) as unknown as PointerEvent;
		const { state, zoom } = chart([40, 60]);
		expect(zoom.dragStart(e(500))).toBe(true);
		expect(zoom.move(e(250))).toBe('drag');
		expect(state.view).toEqual([45, 65]);
		expect(chart().zoom.dragStart(e(500))).toBe(false);
		expect(chart([40, 60], true).zoom.dragStart(e(500))).toBe(false);
	});

	it('scales what a followed window follows, and leaves the view', () => {
		const { state, zoom } = chart([40, 60], true);
		zoom.zoomAt(2, 500);
		expect(state.followed).toEqual([2]);
		expect(state.view).toEqual([40, 60]);
	});
});
