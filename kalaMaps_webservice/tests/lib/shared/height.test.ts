import { describe, expect, it } from 'vitest';
import { knownHeights } from '$lib/shared/height';

describe('knownHeights', () => {
	it('takes a 0 amid heights far from the sea as missing, alone or in a run', () => {
		expect(knownHeights([420, 0, 425, 0, 0, 430])).toEqual([420, null, 425, null, null, 430]);
		expect(knownHeights([0, 420, 0])).toEqual([null, 420, null]);
		expect(knownHeights([-400, 0, -395])).toEqual([-400, null, -395]);
	});

	it('keeps a 0 beside a height near sea level', () => {
		expect(knownHeights([3, 0, 0, 2])).toEqual([3, 0, 0, 2]);
		expect(knownHeights([200, 0, 50])).toEqual([200, 0, 50]);
		expect(knownHeights([0, -2, 120, 0])).toEqual([0, -2, 120, null]);
	});

	it('looks past rows without a height for the neighbours', () => {
		expect(knownHeights([420, null, 0, null, 425])).toEqual([420, null, null, null, 425]);
	});

	it('leaves a drive with no other height as it is', () => {
		expect(knownHeights([0, null, 0])).toEqual([0, null, 0]);
	});
});
