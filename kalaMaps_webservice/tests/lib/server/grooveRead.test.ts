import { beforeEach, describe, expect, it, vi } from 'vitest';

// The second read of a groove brings any number of spans, so its statement must
// not be one the planner can turn into a scan of the whole table.
const m = vi.hoisted(() => ({ kmQueryLong: vi.fn() }));

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: m.kmQueryLong }));

import { queryAheadFixes, queryAnchorPasses } from '$lib/server/storage/groove';
import { MAX_SEG_S } from '$lib/utils/liveGroove';

const T0 = 1767580800000;
const PAD = MAX_SEG_S * 1000;
const ANCHORS = [
	{ m: 0, t: T0, lon: 8.5, lat: 47.3, h: 90 },
	{ m: 200, t: T0 + 20_000, lon: 8.5025, lat: 47.3, h: 90 }
];
/** Two past drives, a day apart, as the probe finds them. */
const PROBED = [2, 1].flatMap((days) => [
	{ last: false, t: T0 - days * 86_400_000 },
	{ last: true, t: T0 - days * 86_400_000 + 20_000 }
]);

const read = () => queryAnchorPasses('alpha', 7, ANCHORS, T0);

beforeEach(() => m.kmQueryLong.mockReset());

describe('queryAnchorPasses', () => {
	it('reads the paired spans one by one through the index', async () => {
		m.kmQueryLong.mockResolvedValueOnce({ rows: PROBED }).mockResolvedValueOnce({ rows: [] });
		await read();
		const [sql, params] = m.kmQueryLong.mock.calls[1];
		// OFFSET 0 is what keeps the subquery from being flattened into a join.
		expect(sql).toMatch(/CROSS JOIN LATERAL \([^]*FROM km_pruned[^]*OFFSET 0\) k/);
		const starts = [2, 1].map((days) => T0 - days * 86_400_000);
		expect(params).toEqual([
			'alpha',
			7,
			starts.map((t) => t - PAD),
			starts.map((t) => t + 20_000 + PAD),
			T0
		]);
	});

	it('reads nothing where no drive passed both ends', async () => {
		m.kmQueryLong.mockResolvedValueOnce({ rows: PROBED.filter((r) => !r.last) });
		expect(await read()).toEqual([]);
		expect(m.kmQueryLong).toHaveBeenCalledTimes(1);
	});
});

describe('queryAheadFixes', () => {
	const fix = (t: number, w?: number) => ({ t, lon: 8.5, lat: 47.3, kmh: 36, w });

	it('reads only past what is held and merges the two', async () => {
		m.kmQueryLong.mockResolvedValueOnce({ rows: [fix(3000, 1)] });
		const got = await queryAheadFixes(
			'alpha',
			7,
			[[1500, 4000]],
			[fix(1000, 1), fix(2000, 1)],
			T0
		);
		expect(m.kmQueryLong.mock.calls[0][1]).toEqual(['alpha', 7, [2001], [4000], T0]);
		expect(got.map((f) => f.t)).toEqual([1000, 2000, 3000]);
		expect(got.every((f) => f.w === undefined)).toBe(true);
	});
});
