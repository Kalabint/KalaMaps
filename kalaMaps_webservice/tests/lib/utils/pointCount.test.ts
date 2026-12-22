import { describe, it, expect } from 'vitest';
import { shortCount, pointsLabel, type PointCount } from '$lib/utils/pointCount';

describe('shortCount', () => {
	it.each([
		[0, '0'],
		[999, '999'],
		[1000, '1.0 k'],
		[1234, '1.2 k'],
		[9949, '9.9 k'],
		[9960, '10 k'],
		[21_400, '21 k'],
		[200_000, '200 k'],
		[999_499, '999 k'],
		[999_500, '1.0 M'],
		[1_400_000, '1.4 M'],
		[135_000_000, '135 M']
	])('%i is %s', (n, text) => {
		expect(shortCount(n)).toBe(text);
	});
});

const est = (n: number): PointCount => ({ n, kind: 'estimate' });
const exact = (n: number): PointCount => ({ n, kind: 'exact' });

describe('pointsLabel', () => {
	it('marks an estimate, an exact count and the bound', () => {
		expect(pointsLabel({ raw: est(21_000), kept: est(900) })!.text).toBe('≈ 21 k points');
		expect(pointsLabel({ raw: exact(42), kept: exact(7) })!.text).toBe('42 points');
		expect(
			pointsLabel({ raw: { n: 200_000, kind: 'atLeast' }, kept: exact(0) })!.text
		).toBe('≥ 200 k points');
		expect(pointsLabel({ raw: exact(1), kept: exact(1) })!.text).toBe('1 point');
	});

	it('gives both counts in the tooltip, and the window of a windowed device', () => {
		const points = { raw: est(21_000), kept: exact(7) };
		expect(pointsLabel(points)!.title).toBe(
			'Raw positions in the input cache: ≈ 21 k\nPositions kept after pruning: 7'
		);
		expect(pointsLabel(points, 'Last 30 days')!.title).toContain('(covers only last 30 days)');
	});

	it('shows the kept count once the cache is empty, and nothing without any', () => {
		expect(pointsLabel({ raw: exact(0), kept: est(1200) })!.text).toBe('≈ 1.2 k points');
		expect(pointsLabel({ raw: exact(0), kept: exact(0) })).toBeNull();
		expect(pointsLabel(undefined)).toBeNull();
	});
});
