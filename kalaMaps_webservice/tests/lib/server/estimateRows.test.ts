import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { estimateRows, type TableStatRow } from '$lib/server/status';

const row = (o: Partial<TableStatRow>): TableStatRow => ({
	n_live_tup: '0',
	reltuples: 0,
	relpages: 0,
	pages: 0,
	counters_reset: false,
	written: '0',
	...o
});

describe('estimateRows', () => {
	it('after a statistics reset extrapolates reltuples over the current pages', () => {
		// the measured case: n_live_tup counts only net inserts since a crash
		const r = row({
			n_live_tup: '2',
			reltuples: 131_266_056,
			relpages: 5_758_167,
			pages: 5_758_167 * 1.1,
			counters_reset: true
		});
		expect(estimateRows(r)).toBe(Math.round(131_266_056 * 1.1));
	});

	it('with intact statistics uses n_live_tup', () => {
		expect(
			estimateRows(row({ n_live_tup: '9000', reltuples: 5000, relpages: 100, pages: 100 }))
		).toBe(9000);
	});

	it('a never-analysed new table falls to n_live_tup', () => {
		expect(
			estimateRows(row({ n_live_tup: '37', reltuples: -1, relpages: 0, pages: 1, counters_reset: true }))
		).toBe(37);
	});

	it('n_live_tup 0 with intact statistics uses reltuples', () => {
		expect(estimateRows(row({ reltuples: 20_836_870, relpages: 1000, pages: 1000 }))).toBe(
			20_836_870
		);
	});

	it('an empty never-analysed table reads 0', () => {
		expect(estimateRows(row({ reltuples: -1 }))).toBe(0);
	});
});
