import { describe, expect, it } from 'vitest';
import { PAGE_BOTTOM, placeNotice, type Obstacle } from '$lib/notices/place';

const pill = { width: 200, height: 36 };
const desk = { width: 1600, height: 1000 };
const phone = { width: 360, height: 646 };

const at = (kind: Obstacle, left: number, top: number, width: number, height: number) => ({
	kind,
	rect: { left, top, width, height, right: left + width, bottom: top + height }
});

describe('placeNotice', () => {
	it('keeps the lower middle of a window without a map', () => {
		expect(placeNotice(pill, desk, [])).toMatchObject({ x: 800, bottom: PAGE_BOTTOM });
	});

	it('takes the lower middle of the map, right of the panels and above the dock', () => {
		const got = placeNotice(pill, desk, [at('map', 500, 0, 1100, 700)]);
		expect(got).toEqual({ x: 1050, bottom: 316, room: 1100 });
	});

	it('centres beside a column over the map, not one that covers the window', () => {
		const map = at('map', 0, 0, 1600, 1000);
		expect(placeNotice(pill, desk, [map, at('side', 40, 30, 400, 940)]).x).toBe(1020);
		const full = at('side', 0, 0, 360, 600);
		expect(placeNotice(pill, phone, [at('map', 0, 0, 360, 646), full]).x).toBe(180);
	});

	it('goes above what it would cover, one box over the other', () => {
		const map = at('map', 0, 0, 360, 646);
		const menu = at('box', 0, 590, 360, 56);
		const legend = at('box', 10, 500, 220, 46);
		expect(placeNotice(pill, phone, [map, legend, menu]).bottom).toBe(646 - 500 + 8);
	});

	it('stays where it is beside a box it does not meet, and ignores one not drawn', () => {
		const map = at('map', 0, 0, 1600, 1000);
		const legend = at('box', 410, 890, 220, 46);
		expect(placeNotice(pill, desk, [map, legend, at('box', 700, 980, 0, 0)]).bottom).toBe(16);
	});
});
