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
	it('gives both counts bare, and marks estimate and bound in the tooltip', () => {
		const label = pointsLabel({ raw: { n: 200_000, kind: 'atLeast' }, kept: est(2_800_000) })!;
		expect(label.raw).toBe('200 k');
		expect(label.kept).toBe('2.8 M');
		expect(label.title).toBe('Input cache: ≥ 200 k\nThinned positions: ≈ 2.8 M');
	});

	it('names the window of a windowed device', () => {
		expect(pointsLabel({ raw: est(21_000), kept: exact(7) }, 'Last 30 days')!.title).toContain(
			'Input cache: ≈ 21 k (covers only last 30 days)'
		);
	});

	it('keeps a count of 0, and is null only while unknown', () => {
		expect(pointsLabel({ raw: exact(0), kept: est(1200) })).toMatchObject({
			raw: '0',
			kept: '1.2 k'
		});
		expect(pointsLabel({ raw: exact(0), kept: exact(0) })).toMatchObject({ raw: '0', kept: '0' });
		expect(pointsLabel(undefined)).toBeNull();
	});
});
