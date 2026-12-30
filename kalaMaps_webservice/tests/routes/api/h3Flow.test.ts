import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ kmQueryLong: vi.fn(), error: vi.fn() }));
vi.mock('$lib/logger', () => ({
	logger: { error: m.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: m.kmQueryLong }));
vi.mock('$lib/server/security/permissions', () => ({ requireStatsAccess: vi.fn() }));

import { GET } from '../../../src/routes/(protected)/api/h3-flow/[z]/[x]/[y]/+server';

function call(z: string, query = '', socket = new EventEmitter()) {
	return GET({
		locals: {},
		params: { z, x: '4290', y: '2867' },
		url: new URL(`http://localhost/api/h3-flow/${z}/4290/2867${query}`),
		platform: { req: { socket } }
	} as never);
}
const sqlOf = () => m.kmQueryLong.mock.calls[0][0] as string;
const paramsOf = () => m.kmQueryLong.mock.calls[0][1] as number[];

beforeEach(() => {
	vi.clearAllMocks();
	m.kmQueryLong.mockResolvedValue({ rows: [{ body: '[[8,47,[[90,50,7,1.2,0.98]]]]' }] });
});

describe('GET /api/h3-flow', () => {
	it('reads the res-12 bins of the hour at street zooms, with the bearing driven', async () => {
		const res = await call('13', '?hour=8');
		expect(sqlOf()).toContain('FROM km_h3_agg\n');
		expect(sqlOf()).toContain('hour_of_day = $5');
		expect(sqlOf()).toContain('atan2(SUM(sum_sin), SUM(sum_cos))');
		expect(paramsOf()).toEqual([13, 4290, 2867, 1, 8]);
		expect(res.headers.get('Cache-Control')).toBe('private, max-age=300');
		expect(await res.json()).toEqual([[8, 47, [[90, 50, 7, 1.2, 0.98]]]]);
	});

	it('leaves the hour out when none is asked for', async () => {
		const res = await call('14', '?min_n=10');
		expect(sqlOf()).not.toContain('hour_of_day');
		expect(paramsOf()).toEqual([14, 4290, 2867, 10]);
		expect(res.headers.get('Cache-Control')).toBe('private, max-age=3600');
	});

	it('below street zooms reads the r10 rollup, all hours, bearings from the cell geometry', async () => {
		await call('11', '?hour=8');
		expect(sqlOf()).toContain('km_h3_agg_by_dir');
		expect(sqlOf()).toContain('km_dir_bins(p.cell::h3index)');
		expect(sqlOf()).not.toContain('hour_of_day');
		expect(sqlOf()).not.toContain('h3_cell_to_children');
		expect(paramsOf()).toEqual([11, 4290, 2867, 1]);
	});

	it('gives each mode its speed by distance, its dwell and how much it agrees', async () => {
		await call('12');
		expect(sqlOf()).toContain('SUM(m2 + sum_speed * sum_speed / t) / SUM(sum_speed) AS kmh');
		expect(sqlOf()).toContain('SUM(t) / SUM(n) AS per_fix');
		expect(sqlOf()).toContain('/ SUM(t) AS r');
		expect(sqlOf()).toContain('round(least(per_fix, 99)::numeric, 1), round(r::numeric, 2)');
	});

	it('probes at res 12 only the children of the r10 cells the rollup knows', async () => {
		await call('13', '?hour=8');
		expect(sqlOf()).toContain('SELECT DISTINCT cell FROM km_h3_agg_by_dir');
		expect(sqlOf()).toContain('h3_cell_to_children(d.cell::h3index, 12)');
		// The parents are looked for around the tile, the children kept by their centre in it.
		expect(sqlOf()).toContain('min_lat - d AS s');
		expect(sqlOf()).toContain('(c.ll)[0] >= b.min_lon AND (c.ll)[0] < b.max_lon');
		expect(sqlOf().match(/h3_polygon_to_cells/g)).toHaveLength(1);
		expect(sqlOf()).toContain('ARRAY[]::polygon[], 10) AS c');
	});

	it.each([
		['', 1],
		['?min_n=', 1],
		['?min_n=many', 1],
		['?hour=8', 1],
		['?hour=8&min_n=4', 4]
	])('takes min_n for "%s": %i', async (query, minN) => {
		await call('13', query);
		expect(paramsOf()[3]).toBe(minN);
	});

	it.each([
		['9', ''],
		['17', ''],
		['x', ''],
		['13', '?hour=24'],
		['13', '?hour=two']
	])('refuses zoom %s %s without a query', async (z, query) => {
		await expect(call(z, query)).rejects.toMatchObject({ status: 400 });
		expect(m.kmQueryLong).not.toHaveBeenCalled();
	});

	it('cancels the query of a tile the browser dropped, with no error log', async () => {
		const socket = new EventEmitter();
		m.kmQueryLong.mockImplementation(async (_sql, _params, opts) => {
			socket.emit('close');
			expect(opts.signal.aborted).toBe(true);
			throw new Error('cancelled');
		});
		expect((await call('13', '', socket)).status).toBe(499);
		expect(m.error).not.toHaveBeenCalled();
	});

	it('answers 503 while fuposta has not made km_dir_bins', async () => {
		m.kmQueryLong.mockRejectedValue(Object.assign(new Error('no function'), { code: '42883' }));
		await expect(call('11')).rejects.toMatchObject({ status: 503 });
	});
});
