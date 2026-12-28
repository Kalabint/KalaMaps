import { describe, it, expect } from 'vitest';
import { pointDepth } from '$lib/utils/pointOrder';
import { getColorForSpeed } from '$lib/utils/trackPoints';

/** A step of a 24 bit depth buffer. */
const step = (depth: number) => Math.round(depth * (2 ** 24 - 1));

describe('pointDepth', () => {
	const speeds = Array.from({ length: 51 }, (_, i) => getColorForSpeed(i * 4));

	it('gives every speed colour a depth of its own', () => {
		const colours = new Set(speeds.map((c) => c.slice(0, 3).join()));
		expect(new Set(speeds.map((c) => step(pointDepth(c)))).size).toBe(colours.size);
	});

	it('puts the brighter in front, and all opaque pixels before the see-through ones', () => {
		expect(pointDepth([255, 255, 255])).toBeLessThan(pointDepth([48, 18, 59]));
		expect(pointDepth([0, 0, 0])).toBeLessThanOrEqual(pointDepth([255, 255, 255], false));
	});
});
