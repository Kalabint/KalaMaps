import { describe, it, expect } from 'vitest';
import { pointDepth, pointOrder } from '$lib/utils/pointOrder';

const at = (timestamp: number, speed = 0) => pointOrder({ properties: { timestamp, speed } as never });
const T = 1_790_000_000;

describe('pointOrder', () => {
	it('says nothing about speed', () => {
		expect(at(T, 0)).toBe(at(T, 108));
	});

	it('spreads the fixes of one drive evenly and on depths of their own', () => {
		const orders = Array.from({ length: 1000 }, (_, i) => at(T + i));
		const tenths = new Array(10).fill(0);
		for (const o of orders) tenths[Math.floor(o * 10)]++;
		for (const n of tenths) expect(Math.abs(n - 100)).toBeLessThan(5);
		// Steps of a 24 bit depth buffer.
		const depths = new Set(orders.map((o) => Math.round(pointDepth(o) * (2 ** 24 - 1))));
		expect(depths.size).toBe(1000);
	});

	it('puts all opaque pixels before the see-through ones', () => {
		expect(pointDepth(0.999)).toBeLessThan(pointDepth(0, false));
	});
});
