import { describe, expect, it, vi } from 'vitest';
import { onceBoth } from '../../../../src/lib/utils/follow/onceBoth';

describe('onceBoth', () => {
	it('runs once, with both there, in either order', () => {
		for (const [first, second] of [
			['map', 'data'],
			['data', 'map']
		] as const) {
			const run = vi.fn();
			const gate = onceBoth(run);
			gate[first]();
			gate[first]();
			expect(run).not.toHaveBeenCalled();
			gate[second]();
			gate[second]();
			gate[first]();
			expect(run).toHaveBeenCalledTimes(1);
		}
	});
});
