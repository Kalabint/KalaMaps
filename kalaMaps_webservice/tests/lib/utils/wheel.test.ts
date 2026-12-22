import { describe, it, expect } from 'vitest';
import { wheelPixels } from '$lib/utils/wheel';

const wheel = (deltaMode: number, deltaX: number, deltaY: number) =>
	new WheelEvent('wheel', { deltaMode, deltaX, deltaY });

describe('wheelPixels', () => {
	it('passes pixels through', () => {
		expect(wheelPixels(wheel(0, -7, 100), 800)).toEqual({ dx: -7, dy: 100 });
	});

	it('counts a line as 40 px', () => {
		expect(wheelPixels(wheel(1, -1, 3), 800)).toEqual({ dx: -40, dy: 120 });
	});

	it('counts a page as pagePx', () => {
		expect(wheelPixels(wheel(2, 1, -1), 800)).toEqual({ dx: 800, dy: -800 });
	});

	it('reads deltaMode before the deltas', () => {
		const read: string[] = [];
		const e = {
			get deltaX() {
				read.push('deltaX');
				return 0;
			},
			get deltaY() {
				read.push('deltaY');
				return 3;
			},
			get deltaMode() {
				read.push('deltaMode');
				return 1;
			}
		};
		wheelPixels(e as WheelEvent, 800);
		expect(read[0]).toBe('deltaMode');
	});
});
