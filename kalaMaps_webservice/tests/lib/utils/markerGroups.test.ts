import { describe, it, expect } from 'vitest';
import { groupPoints } from '$lib/utils/markerGroups';

describe('groupPoints', () => {
	const pts = [
		{ id: 3, x: 0, y: 0 },
		{ id: 1, x: 10, y: 10 },
		{ id: 2, x: 200, y: 0 },
		{ id: 4, x: 30, y: 0 }
	];

	it('puts points within the radius of a seed together, seeds in id order', () => {
		expect(groupPoints(pts, 40, new Set())).toEqual([[1, 3, 4], [2]]);
	});

	it('returns every point once as its own group below the radius', () => {
		expect(groupPoints(pts, 5, new Set())).toEqual([[1], [2], [3], [4]]);
	});

	it('never groups a point kept alone', () => {
		expect(groupPoints(pts, 40, new Set([3]))).toEqual([[1, 4], [2], [3]]);
	});
});

describe('groupPoints with ref keys', () => {
	it('orders one server\'s keys by numeric device id, so grouping matches bare ids', () => {
		const pts = [
			{ id: 's:10', x: 0, y: 0 },
			{ id: 's:2', x: 30, y: 0 },
			{ id: 's:3', x: 60, y: 0 }
		];
		expect(groupPoints(pts, 40, new Set())).toEqual([['s:2', 's:3', 's:10']]);
	});
});
