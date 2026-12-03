import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { arrowState, buildFlow } from '$lib/utils/pipelineFlow';

const NOW = '2026-05-10T12:00:00Z';
const workers = [
	{ name: 'loader', alive: true, detail: { tick_s: 60, sources: 1, current_job: null } },
	{ name: 'pruner', alive: true, detail: { tick_s: 60, enabled: true, current_job: null } },
	{
		name: 'fuposta-ingestor',
		alive: true,
		health: 'fresh' as const,
		detail: { tick_s: 60, h3_enabled_devices: 2 }
	}
];
const tables = [
	{ name: 'km_positions', rows: 56000, latestFixtime: '2026-05-10T11:59:00Z' },
	{ name: 'km_pruned', rows: 20456, latestFixtime: '2026-05-10T11:58:00Z' },
	{ name: 'km_h3_agg', rows: 4825, latestFixtime: '2026-05-10T11:00:00Z' }
];

describe('buildFlow', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(NOW));
	});
	afterEach(() => vi.useRealTimers());

	it('lists Traccar, then worker and store by turns', () => {
		const flow = buildFlow(workers, tables);
		expect(flow.map((n) => n.title)).toEqual([
			'Traccar',
			'Loader',
			'Input cache',
			'Pruner',
			'Pruned positions',
			'H3 ingestor',
			'H3 database'
		]);
		expect(flow.map((n) => n.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
		expect(flow[2].lines).toEqual(['positions', 'latest 1m ago']);
		expect(flow[1].lines).toEqual(['every 60 s']);
		expect(flow[4].feeds).toBe('Map, Replay, Share links');
		expect(flow[6].feeds).toBe('Statistics');
	});

	it('warns without a connection', () => {
		const flow = buildFlow(
			[{ ...workers[0], detail: { tick_s: 60, sources: 0 } }, workers[1], workers[2]],
			tables
		);
		expect(flow[0]).toMatchObject({ state: 'warn', value: '0', lines: ['connections'] });
		expect(flow[1].state).toBe('warn');
		expect(arrowState(flow, 0)).toBe('warn');
	});

	it('shows a paused pruner, one that is behind, and a running job', () => {
		const paused = buildFlow(
			[workers[0], { ...workers[1], detail: { tick_s: 60, enabled: false } }, workers[2]],
			tables
		);
		expect(paused[3]).toMatchObject({ state: 'warn', value: 'paused' });

		const behind = buildFlow(workers, [
			tables[0],
			{ ...tables[1], latestFixtime: '2026-05-10T09:00:00Z' },
			tables[2]
		]);
		expect(behind[3]).toMatchObject({ state: 'warn', value: 'running' });
		expect(behind[3].lines).toEqual(['behind', 'every 60 s']);

		const busy = buildFlow(
			[workers[0], { ...workers[1], detail: { tick_s: 60, enabled: true, current_job: 7 } }, workers[2]],
			tables
		);
		expect(busy[3]).toMatchObject({ busy: true, lines: ['job #7'] });
	});

	it('marks a stopped or missing worker and the arrows beside it', () => {
		const flow = buildFlow([workers[0], { ...workers[1], alive: false }], tables);
		expect(flow[3]).toMatchObject({ state: 'off', value: 'stopped' });
		expect(flow[5]).toMatchObject({ state: 'off', value: 'not reported' });
		expect([2, 3, 4, 5].map((i) => arrowState(flow, i))).toEqual(['off', 'off', 'off', 'off']);
		expect(arrowState(flow, 1)).toBe('ok');
	});

	it('names an ingestor without devices', () => {
		const flow = buildFlow(
			[workers[0], workers[1], { ...workers[2], health: 'stale', detail: { h3_enabled_devices: 0 } }],
			tables
		);
		expect(flow[5]).toMatchObject({ state: 'warn', lines: ['no device takes part'] });
	});
});
