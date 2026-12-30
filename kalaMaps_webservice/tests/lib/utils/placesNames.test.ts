import { describe, it, expect } from 'vitest';
import { anchorsFor, labelSpot, nameBox, type RoadSample } from '$lib/utils/placesNames';

const size = { w: 360, h: 300 };
/** A road from (x0, y0) to (x1, y1), a point every 5 px. */
const road = (x0: number, y0: number, x1: number, y1: number, w = 5): RoadSample[] => {
	const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 5);
	return Array.from({ length: n + 1 }, (_, i) => ({
		x: x0 + ((x1 - x0) * i) / n,
		y: y0 + ((y1 - y0) * i) / n,
		w
	}));
};

describe('anchorsFor', () => {
	const dot = { x: 180, y: 150, width: 90 };

	it('tries the side away from the road first', () => {
		expect(anchorsFor(dot, size, [])[0]).toBe('left');
		// A road to the east: the text goes west of the dot.
		expect(anchorsFor(dot, size, road(180, 150, 360, 150))[0]).toBe('right');
		// Roads to both sides: above.
		expect(anchorsFor(dot, size, road(0, 150, 360, 150))[0]).toBe('bottom');
	});

	it('prefers the thinner of two roads where every side has one', () => {
		const thick = road(180, 150, 360, 150, 6);
		const thin = road(0, 150, 180, 150, 2);
		const up = road(180, 0, 180, 300, 6);
		const got = anchorsFor(dot, size, [...thick, ...thin, ...up]);
		expect(got.indexOf('right')).toBeLessThan(got.indexOf('left'));
	});

	it('offers no side on which the name would leave the map', () => {
		for (const x of [5, 355]) {
			const got = anchorsFor({ x, y: 150, width: 90 }, size, []);
			expect(got.length).toBeGreaterThan(0);
			for (const a of got) {
				const b = nameBox(x, 150, 90, a);
				expect(b.x0).toBeGreaterThanOrEqual(0);
				expect(b.x1).toBeLessThanOrEqual(360);
			}
		}
		// Too wide to lie beside a dot at the edge.
		expect(anchorsFor({ x: 5, y: 150, width: 400 }, size, [])).toEqual([]);
	});
});

describe('labelSpot', () => {
	const outline = (x: number, y: number) => ({ x0: x, y0: y, x1: x + 20, y1: y + 20 });

	it('takes a free side of the outline, clear of road and dot', () => {
		const at = labelSpot([outline(170, 140)], 80, size, road(0, 125, 360, 125), [
			{ x: 180, y: 175 }
		])!;
		// Above is the road, below the dot: to a side.
		expect(at.x).not.toBe(180);
		expect(at.y).toBe(150);
	});

	it('goes to the outline with the most room, or nowhere', () => {
		const roads = road(0, 100, 360, 100);
		const at = labelSpot([outline(100, 105), outline(100, 220)], 80, size, roads, [])!;
		expect(at.y).toBeGreaterThan(180);
		const full = Array.from({ length: 31 }, (_, i) => road(0, i * 10, 360, i * 10)).flat();
		expect(labelSpot([outline(170, 140)], 80, size, full, [])).toBeNull();
		expect(labelSpot([], 80, size, [], [])).toBeNull();
	});
});
