import { describe, it, expect } from 'vitest';
import { cardCoverTop, clampOffset, coveredBottom } from '$lib/utils/cardPlacement';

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
