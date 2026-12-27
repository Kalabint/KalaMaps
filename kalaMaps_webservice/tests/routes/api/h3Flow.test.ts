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
	m.kmQueryLong.mockResolvedValue({ rows: [{ body: '[[8,47,[[90,50,7]]]]' }] });
});

describe('GET /api/h3-flow', () => {
	it('reads the res-12 bins of the hour at street zooms, with the bearing driven', async () => {
		const res = await call('13', '?hour=8');
		expect(sqlOf()).toContain('FROM km_h3_agg\n');
		expect(sqlOf()).toContain('hour_of_day = $5');
		expect(sqlOf()).toContain('atan2(SUM(sum_sin), SUM(sum_cos))');
		expect(sqlOf()).not.toContain('km_h3_agg_by_dir');
		expect(paramsOf()).toEqual([13, 4290, 2867, 2, 8]);
		expect(res.headers.get('Cache-Control')).toBe('private, max-age=300');
		expect(await res.json()).toEqual([[8, 47, [[90, 50, 7]]]]);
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
		expect(paramsOf()).toEqual([11, 4290, 2867, 2]);
	});

	it.each(['', '?min_n=', '?min_n=many'])('takes the default min_n for "%s"', async (query) => {
		await call('13', query);
		expect(paramsOf()).toEqual([13, 4290, 2867, 2]);
	});

	it('leaves standing time out of both tables', async () => {
		await call('13');
		expect(sqlOf()).toContain('SUM(t) <= SUM(n) * 15');
		expect(sqlOf()).toContain('SUM(sum_speed) >= 5 * SUM(t)');
		m.kmQueryLong.mockClear();
		await call('10');
		expect(sqlOf()).toContain('t <= n * 15');
		expect(sqlOf()).toContain('sum_speed >= 5 * t');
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
