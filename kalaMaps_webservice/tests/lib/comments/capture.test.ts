import { describe, it, expect } from 'vitest';
import { fitShot, keepSelected, hideOverlaidBars } from '$lib/comments/capture';

/** A picture whose bytes follow its area and quality. */
const encoder = (full: number, tried: [number, number][]) => async (size: number, q: number) => {
	tried.push([size, q]);
	return { size: full * size * size * q };
};

describe('fitShot', () => {
	it('takes the best quality that fits', async () => {
		const tried: [number, number][] = [];
		const fit = await fitShot(encoder(600, tried), 450);
		expect(tried).toEqual([
			[1, 0.85],
			[1, 0.7]
		]);
		expect(fit?.size).toBe(1);
	});

	it('goes down in size once the lowest quality does not fit', async () => {
		const tried: [number, number][] = [];
		const fit = await fitShot(encoder(2000, tried), 450);
		expect(fit?.size).toBe(0.64);
		expect(tried.filter(([size]) => size === 1)).toHaveLength(4);
	});

	it('gives nothing where not even the smallest fits', async () => {
		expect(await fitShot(async () => ({ size: 10 }), 5)).toBeNull();
	});
});

describe('what the copy of the page would lose', () => {
	it('keeps the choice of a select, without touching the page', () => {
		const live = document.createElement('div');
		live.innerHTML = '<select><option selected>one</option><option>two</option></select>';
		const copy = live.cloneNode(true) as HTMLElement;
		live.querySelector('select')!.selectedIndex = 1;
		keepSelected(live, copy);
		expect(copy.querySelector('select')!.selectedIndex).toBe(1);
		expect(live.querySelector('option')!.hasAttribute('selected')).toBe(true);
	});

	it('draws no scroll bar where the screen has none, and puts the page back', () => {
		document.body.innerHTML = '<div style="overflow-y: auto; scrollbar-width: thin"></div>';
		const box = document.body.firstElementChild as HTMLElement;
		const undo = hideOverlaidBars();
		expect(box.style.scrollbarWidth).toBe('none');
		undo();
		expect(box.style.scrollbarWidth).toBe('thin');
	});
});
