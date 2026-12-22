/** One line is 40 px, as in MapLibre's scroll zoom: a Firefox notch of 3 lines is about a Chrome notch. */
const LINE_PX = 40;

/**
 * A wheel event's deltas in CSS pixels; `pagePx` is what one page stands for.
 *
 * deltaMode is read before the deltas: Firefox reports pixels to a page that
 * reads the deltas first. Call this before touching deltaX or deltaY.
 */
export function wheelPixels(e: WheelEvent, pagePx: number): { dx: number; dy: number } {
	const mode = e.deltaMode;
	const unit =
		mode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : mode === WheelEvent.DOM_DELTA_PAGE ? pagePx : 1;
	return { dx: e.deltaX * unit, dy: e.deltaY * unit };
}
