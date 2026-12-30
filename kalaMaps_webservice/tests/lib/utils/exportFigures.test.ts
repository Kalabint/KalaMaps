import { describe, it, expect } from 'vitest';

import { exportText, thinnedOnlyText, type ThinnedOnly } from '$lib/utils/exportFigures';

const day = (iso: string) => iso.slice(0, 10);
const gap = (from: string | null, to: string | null): ThinnedOnly => ({
	from: from && `${from}T12:00:00Z`,
	to: to && `${to}T12:00:00Z`
});
const tail = ' only thinned positions are stored: there the points lie further apart.';

describe('thinnedOnlyText', () => {
	it.each([
		[[gap(null, '2024-03-12')], 'Before 2024-03-12'],
		[[gap('2024-03-12', null)], 'Since 2024-03-12'],
		[[gap('2024-03-12', '2024-03-12')], 'On 2024-03-12'],
		[
			[gap(null, '2023-01-01'), gap('2024-03-01', '2024-04-01')],
			'Before 2023-01-01 and from 2024-03-01 to 2024-04-01'
		]
	])('names the stretches %#', (gaps, when) => {
		expect(thinnedOnlyText(gaps, day)).toBe(when + tail);
	});

	it('with many stretches, the time they lie in', () => {
		const patches = [1, 2, 3, 4].map((m) => gap(`2024-0${m}-01`, `2024-0${m}-02`));
		expect(thinnedOnlyText(patches, day)).toBe(
			'Between 2024-01-01 and 2024-04-02, in places,' + tail
		);
		expect(thinnedOnlyText([gap(null, '2023-01-01'), ...patches], day)).toBe(
			'Before 2024-04-02, in places,' + tail
		);
		expect(thinnedOnlyText([...patches, gap('2025-01-01', null)], day)).toBe(
			'Since 2024-01-01, in places,' + tail
		);
		expect(
			thinnedOnlyText([gap(null, '2023-01-01'), ...patches, gap('2025-01-01', null)], day)
		).toBe('In places,' + tail);
	});

	it('nothing raw at all', () => {
		expect(thinnedOnlyText([gap(null, null)], day)).toBe('Only thinned positions are stored.');
	});
});

describe('exportText', () => {
	it('says that the counts are estimates, and no more where nothing is missing', () => {
		const f = {
			all: { n: 2_100_000, kind: 'estimate' as const },
			thinned: { n: 150, kind: 'exact' as const },
			gaps: []
		};
		expect(exportText(f, day)).toBe('All positions: about 2.1 M. Thinned: about 150.');
	});

	it('nothing of one kind is none, not about 0', () => {
		const f = {
			all: { n: 500, kind: 'estimate' as const },
			thinned: { n: 0, kind: 'exact' as const },
			gaps: []
		};
		expect(exportText(f, day)).toBe('All positions: about 500. Thinned: none.');
	});
});
