/** Geometry for the map's floating device card. */

export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** The least height of free map between floating cards that shows a marker and its name. */
export const FOLLOW_BAND_PX = 70;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The translation that keeps a dragged card inside `bounds`. `home` is the card's
 * box with no translation; a card larger than the bounds sits on their top-left.
 */
export function clampOffset(
	want: { x: number; y: number },
	home: Box,
	bounds: Box
): { x: number; y: number } {
	const loX = bounds.left - home.left;
	const hiX = bounds.right - home.right;
	const loY = bounds.top - home.top;
	const hiY = bounds.bottom - home.bottom;
	return {
		x: hiX < loX ? loX : clamp(want.x, loX, hiX),
		y: hiY < loY ? loY : clamp(want.y, loY, hiY)
	};
}

/** True when `slot` reaches across the middle of `container`: full width on a phone, a side column on desktop. */
function spansMiddle(container: Box, slot: Box): boolean {
	const mid = (container.left + container.right) / 2;
	return slot.left <= mid && slot.right >= mid;
}

/**
 * How far up from the map container's bottom edge the layout's bottom slot (the
 * bottom menu, the drive card, the phone's band) reaches over its middle. Zero
 * when there is no slot, when it lies below the container (the container is
 * already inset past it) or when it is only a side column (the desktop sidebar).
 */
export function coveredBottom(container: Box, slot: Box | null | undefined): number {
	if (!slot || !spansMiddle(container, slot)) return 0;
	return Math.max(0, Math.round(container.bottom - slot.top));
}

/**
 * How far up from the map's bottom edge a phone's device card covers it: to the
 * card's top, while the card lies over the middle of the map, where the followed
 * device stands, and in its lower half. Zero otherwise: beside a card dragged
 * aside or raised the map is in view. `map` is the part no side panel covers.
 */
export function cardCover(map: Box, card: Box | null | undefined): number {
	if (!card) return 0;
	const low = card.top + card.bottom > map.top + map.bottom;
	return low && spansMiddle(map, card) ? Math.max(0, Math.round(map.bottom - card.top)) : 0;
}

/**
 * How far down from the map's top edge a floating card covers it: to the card's
 * bottom, while the card spans more than half the map's width (a phone) and its
 * middle lies in the upper half. Zero otherwise: a card in a corner of a wide map
 * leaves the middle in view.
 */
export function cardCoverTop(map: Box, card: Box | null | undefined): number {
	if (!card) return 0;
	const wide = card.right - card.left > (map.right - map.left) / 2;
	const high = card.top + card.bottom < map.top + map.bottom;
	return wide && high ? Math.max(0, Math.round(card.bottom - map.top)) : 0;
}

/**
 * How far above its resting place a phone's gauge stands so that it sits directly
 * on an open device card, or null where there is no room for it: it would leave the
 * map at the top or lie on one of `blockers` (top bar, map buttons). Zero with no
 * card, or one that is not under it. `home` is the gauge's box at rest.
 */
export function gaugeLift(
	home: Box,
	card: Box | null | undefined,
	blockers: Box[],
	top: number,
	gap = 8
): number | null {
	const across = (b: Box) => b.left < home.right && b.right > home.left;
	if (!card || !across(card) || card.top >= home.bottom + gap || card.bottom <= home.top) return 0;
	const lift = Math.ceil(home.bottom - card.top + gap);
	const high = home.top - lift;
	const low = home.bottom - lift;
	const blocked = blockers.some((b) => across(b) && b.top < low && b.bottom > high);
	return high < top || blocked ? null : lift;
}

/**
 * The height of the chart band under the map until its edge is dragged: `want`,
 * less where the map would keep under a third of `free`, the height between the
 * header and the bottom menu. `card` is what else stands in that height, and
 * `least` the band's own minimum.
 */
export function dockDefaultHeight(want: number, free: number, card: number, least: number): number {
	return Math.max(least, Math.min(want, free - card - Math.ceil(free / 3)));
}
