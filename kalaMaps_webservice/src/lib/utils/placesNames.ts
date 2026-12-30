/**
 * What MapLibre cannot see when it places the names of the Places card: the roads
 * drawn under them and the map's edge. For each dot this gives the sides to try,
 * those over the least road first and none that leave the map; and it finds room
 * for the label of the new ground. Names against names stay MapLibre's. Screen px.
 */

export interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** A point of a drawn road; `w` its width. */
export interface RoadSample {
	x: number;
	y: number;
	w: number;
}

export const NAME_PX = 12;
/** A line of text with its halo. */
const HEIGHT = 16;
/** From the dot to the text, in ems: straight and on a corner. */
const OFF = 0.9;
const DIAG = 0.65;
const EDGE = 2;

/** MapLibre's anchors by preference, each with its offset in ems. */
export const ANCHORS = [
	['left', [OFF, 0]],
	['right', [-OFF, 0]],
	['bottom', [0, -OFF]],
	['top', [0, OFF]],
	['bottom-left', [DIAG, -DIAG]],
	['top-left', [DIAG, DIAG]],
	['bottom-right', [-DIAG, -DIAG]],
	['top-right', [-DIAG, DIAG]]
] as const;

export type Anchor = (typeof ANCHORS)[number][0];

/** Where the text lies for an anchor: the anchor names the side of the text at the dot. */
export function nameBox(x: number, y: number, width: number, anchor: Anchor): Box {
	const [ox, oy] = ANCHORS.find(([a]) => a === anchor)![1];
	const px = x + ox * NAME_PX;
	const py = y + oy * NAME_PX;
	const x0 = anchor.includes('left') ? px : anchor.includes('right') ? px - width : px - width / 2;
	const y0 = anchor.startsWith('top')
		? py
		: anchor.startsWith('bottom')
			? py - HEIGHT
			: py - HEIGHT / 2;
	return { x0, y0, x1: x0 + width, y1: y0 + HEIGHT };
}

const inside = (b: Box, w: number, h: number) =>
	b.x0 >= EDGE && b.y0 >= EDGE && b.x1 <= w - EDGE && b.y1 <= h - EDGE;

const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** 0 inside the box. */
const distance = (b: Box, x: number, y: number) =>
	Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.y0 - y, 0, y - b.y1));

/**
 * The anchors that keep the whole name on the map, those over the least road
 * first, weighed by its width; none: the name is left out. `blocked` are the
 * map's own controls.
 */
export function anchorsFor(
	dot: { x: number; y: number; width: number },
	size: { w: number; h: number },
	roads: readonly RoadSample[],
	blocked: readonly Box[] = []
): Anchor[] {
	return ANCHORS.flatMap(([anchor], i) => {
		const box = nameBox(dot.x, dot.y, dot.width, anchor);
		if (!inside(box, size.w, size.h)) return [];
		let cost = blocked.some((b) => meets(box, b)) ? 1e6 : 0;
		for (const s of roads) if (distance(box, s.x, s.y) <= s.w / 2) cost += s.w * s.w;
		return [{ anchor, cost, i }];
	})
		.sort((a, b) => a.cost - b.cost || a.i - b.i)
		.map((c) => c.anchor);
}

/** Room searched beyond this is not told apart. */
const CLEAR = 40;

/**
 * The centre for a label beside one of the outlines, clear of roads, dots and
 * controls: of all free sides of all outlines the one with the most room. Null
 * where none is free.
 */
export function labelSpot(
	outlines: readonly Box[],
	width: number,
	size: { w: number; h: number },
	roads: readonly RoadSample[],
	dots: readonly { x: number; y: number }[],
	blocked: readonly Box[] = []
): { x: number; y: number } | null {
	let best: { x: number; y: number } | null = null;
	let bestRoom = -1;
	const gap = 4;
	for (const o of outlines) {
		const cx = (o.x0 + o.x1) / 2;
		const cy = (o.y0 + o.y1) / 2;
		const sides = [
			{ x: cx, y: o.y0 - gap - HEIGHT / 2 },
			{ x: cx, y: o.y1 + gap + HEIGHT / 2 },
			{ x: o.x1 + gap + width / 2, y: cy },
			{ x: o.x0 - gap - width / 2, y: cy }
		];
		for (const at of sides) {
			const box = {
				x0: at.x - width / 2,
				y0: at.y - HEIGHT / 2,
				x1: at.x + width / 2,
				y1: at.y + HEIGHT / 2
			};
			if (!inside(box, size.w, size.h) || blocked.some((b) => meets(box, b))) continue;
			let room = CLEAR;
			// Past the road's edge and the halo; past a dot and its ring.
			for (const s of roads) room = Math.min(room, distance(box, s.x, s.y) - s.w / 2 - 3);
			for (const d of dots) room = Math.min(room, distance(box, d.x, d.y) - 9);
			if (room >= 0 && room > bestRoom) {
				best = at;
				bestRoom = room;
			}
		}
	}
	return best;
}
