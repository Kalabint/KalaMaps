import { describe, expect, it } from 'vitest';
import { aheadMargin, findScrollRoot } from './loadOnVisible';

function chain(...styles: string[]): HTMLElement {
	// styles[0] is the outermost ancestor; the returned node is the innermost child.
	let parent: HTMLElement | null = null;
	for (const s of styles) {
		const el = document.createElement('div');
		el.dataset.o = s;
		parent?.appendChild(el);
		parent = el;
	}
	const node = document.createElement('div');
	parent!.appendChild(node);
	return node;
}
const read = (el: HTMLElement) => el.dataset.o ?? 'visible';

describe('findScrollRoot', () => {
	it('picks the nearest auto or scroll ancestor', () => {
		const node = chain('scroll', 'visible', 'auto', 'visible');
		expect(findScrollRoot(node, read)?.dataset.o).toBe('auto');
	});
	it('skips hidden and visible overflow', () => {
		const node = chain('scroll', 'hidden', 'visible');
		expect(findScrollRoot(node, read)?.dataset.o).toBe('scroll');
	});
	it('is null with no scrolling ancestor', () => {
		expect(findScrollRoot(chain('visible', 'hidden'), read)).toBeNull();
	});
});

describe('aheadMargin', () => {
	it('reaches the given heights below the root only', () => {
		expect(aheadMargin(400, 2)).toBe('0px 0px 800px 0px');
		expect(aheadMargin(333, 1.5)).toBe('0px 0px 500px 0px');
	});
	it('is zero for no look-ahead', () => {
		expect(aheadMargin(400, 0)).toBe('0px 0px 0px 0px');
	});
});
