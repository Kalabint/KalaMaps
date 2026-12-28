import { describe, it, expect } from 'vitest';
import { dockDefaultHeight, cardCoverTop, clampOffset, coveredBottom, gaugeLift } from '$lib/utils/cardPlacement';

const bounds = { left: 100, top: 0, right: 500, bottom: 400 };
const home = { left: 200, top: 300, right: 400, bottom: 380 };

describe('clampOffset', () => {
	it('passes a move inside the bounds', () => {
		expect(clampOffset({ x: 10, y: -50 }, home, bounds)).toEqual({ x: 10, y: -50 });
	});
	it('stops at each edge', () => {
		expect(clampOffset({ x: -999, y: -999 }, home, bounds)).toEqual({ x: -100, y: -300 });
		expect(clampOffset({ x: 999, y: 999 }, home, bounds)).toEqual({ x: 100, y: 20 });
	});
	it('pins a card larger than the bounds to the top-left', () => {
		const big = { left: 150, top: 10, right: 650, bottom: 500 };
		expect(clampOffset({ x: 30, y: 30 }, big, bounds)).toEqual({ x: -50, y: -10 });
	});
});

describe('coveredBottom', () => {
	const container = { left: 0, top: 0, right: 400, bottom: 700 };
	it('is how far a full-width slot reaches over the container', () => {
		expect(coveredBottom(container, { left: 0, top: 590, right: 400, bottom: 800 })).toBe(110);
	});
	it('is zero for no slot, a slot below, or a side column', () => {
		expect(coveredBottom(container, null)).toBe(0);
		expect(coveredBottom(container, { left: 0, top: 700, right: 400, bottom: 760 })).toBe(0);
		expect(coveredBottom({ ...container, right: 1200 }, { left: 40, top: 500, right: 440, bottom: 800 })).toBe(0);
	});
});

describe('cardCoverTop', () => {
	const map = { left: 0, top: 0, right: 390, bottom: 800 };

	it('counts a wide card in the upper half down to its bottom', () => {
		expect(cardCoverTop(map, { left: 45, top: 80, right: 345, bottom: 187 })).toBe(187);
	});
	it('measures from the map top, not the window top', () => {
		expect(cardCoverTop({ ...map, top: 50, bottom: 850 }, { left: 45, top: 130, right: 345, bottom: 237 })).toBe(187);
	});
	it('ignores a card no wider than half the map', () => {
		expect(cardCoverTop({ ...map, right: 1000 }, { left: 20, top: 80, right: 320, bottom: 187 })).toBe(0);
	});
	it('ignores a card whose middle is in the lower half', () => {
		expect(cardCoverTop(map, { left: 20, top: 500, right: 370, bottom: 700 })).toBe(0);
	});
	it('is zero with no card', () => {
		expect(cardCoverTop(map, null)).toBe(0);
		expect(cardCoverTop(map, undefined)).toBe(0);
	});
});

describe('gaugeLift', () => {
	const box = (left: number, top: number, right: number, bottom: number) => ({
		left,
		top,
		right,
		bottom
	});
	// A 390 x 780 phone: the gauge at rest bottom right, the top bar above the map.
	const home = box(240, 578, 370, 708);
	const bar = box(0, 0, 390, 56);
	const buttons = box(341, 66, 380, 192);

	it('stays home without a card', () => {
		expect(gaugeLift(home, null, [bar, buttons], 0)).toBe(0);
	});

	it('stands on an open card, a gap above it', () => {
		const card = box(15, 400, 375, 716);
		const lift = gaugeLift(home, card, [bar, buttons], 0)!;
		expect(home.bottom - lift).toBe(card.top - 8);
	});

	it('is not drawn where it would lie on the buttons or the top bar', () => {
		expect(gaugeLift(home, box(15, 300, 375, 716), [bar, buttons], 0)).toBeNull();
		expect(gaugeLift(home, box(15, 150, 375, 716), [bar], 0)).toBeNull();
		expect(gaugeLift(home, box(15, 100, 375, 716), [], 0)).toBeNull();
	});

	it('stays home beside a card and under a card dragged up clear of it', () => {
		expect(gaugeLift(home, box(15, 400, 230, 716), [bar], 0)).toBe(0);
		expect(gaugeLift(home, box(15, 100, 375, 500), [bar], 0)).toBe(0);
		expect(gaugeLift(home, box(15, 730, 375, 770), [bar], 0)).toBe(0);
	});
});

describe('dockDefaultHeight', () => {
	it('gives the map a third of the height above the menu', () => {
		// 548 px between header and menu, 148 of them the drive card: the map keeps 183.
		expect(dockDefaultHeight(291, 548, 148, 120)).toBe(217);
	});

	it('leaves the wanted height where the map has its third, and the band its least', () => {
		expect(dockDefaultHeight(291, 548, 0, 120)).toBe(291);
		expect(dockDefaultHeight(291, 300, 148, 120)).toBe(120);
	});
});
