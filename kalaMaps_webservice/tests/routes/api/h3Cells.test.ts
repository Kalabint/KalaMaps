import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));
vi.mock('$lib/logger', () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: m.kmQuery,
	kmQueryLong: m.kmQueryLong
}));
vi.mock('$lib/server/security/permissions', () => ({ requireStatsAccess: vi.fn() }));

import { GET } from '../../../src/routes/(protected)/api/h3-cells/[z]/[x]/[y]/+server';

let now = 0;
/** The SQL and the parameters of one tile, with the hour rollup's comment as `mark`. */
async function tile(z: string, query: string, mark: string | null) {
	m.kmQuery.mockResolvedValue({ rows: [{ value: null, by_hour: mark }] });
	m.kmQueryLong.mockClear();
	// past the state cache
	vi.setSystemTime((now += 60_000));
	await GET({
		locals: {},
		params: { z, x: '1', y: '1' },
		url: new URL(`http://localhost/api/h3-cells/${z}/1/1${query}`),
		platform: { req: { socket: new EventEmitter() } }
	} as never);
	const [sql, params] = m.kmQueryLong.mock.calls[0] as [string, number[]];
	return { sql, params };
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	m.kmQueryLong.mockResolvedValue({ rows: [] });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('GET /api/h3-cells, one hour zoomed far out', () => {
	it.each([
		['0', 2],
		['3', 4],
		['5', 6]
	])('reads the filled hour rollup at zoom %s', async (z, res) => {
		const { sql, params } = await tile(z, '?collapse=day&time_bin=8', 'ready');
		expect(sql).toContain(
			`FROM km_h3_agg_by_hour WHERE resolution = ${res}::smallint AND hour_of_day = 8::smallint`
		);
		expect(sql).not.toContain('h3_polygon_to_cells');
		expect(params).toEqual([Number(z), 1, 1]);
	});

	it.each([[null], ['filling 604189371075133439']])(
		'sums km_h3_agg while the rollup is marked %s',
		async (mark) => {
			const { sql, params } = await tile('5', '?collapse=day&time_bin=8', mark);
			expect(sql).not.toContain('km_h3_agg_by_hour');
			expect(sql).toContain('FROM km_h3_agg s');
			expect(params).toEqual([5, 1, 1, 8]);
		}
	);

	it('leaves the finer resolutions to km_h3_agg', async () => {
		const { sql } = await tile('7', '?collapse=day&time_bin=8', 'ready');
		expect(sql).toContain('FROM km_h3_agg s');
		expect(sql).not.toContain('km_h3_agg_by_hour');
	});

	it('takes the week-hour view of light mode to the same hour', async () => {
		const { sql } = await tile('5', '?time_bin=32', 'ready');
		expect(sql).toContain('hour_of_day = 8::smallint');
	});

	it('leaves the all-hours view on its own rollup', async () => {
		const { sql } = await tile('5', '?collapse=all', 'ready');
		expect(sql).toContain('FROM km_h3_agg_all WHERE resolution = 6::smallint');
	});
});

describe('GET /api/h3-cells without time_bin', () => {
	// A Wednesday at 14 h local time: hour 62 of the week.
	const wednesday = new Date(2026, 0, 7, 14).getTime();

	it('takes the hour of the day for collapse=day', async () => {
		now = wednesday;
		const { params } = await tile('7', '?collapse=day', null);
		expect(params).toEqual([7, 1, 1, 14]);
	});
});
