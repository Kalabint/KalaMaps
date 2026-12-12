import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	buildFlow,
	drainRate,
	linkState,
	pushSample,
	writeRate,
	type FlowSample,
	type PipelineStatus
} from '$lib/utils/pipelineFlow';

const NOW = '2026-05-10T12:00:00Z';
const status: PipelineStatus = {
	workers: [
		{
			name: 'loader',
			version: '0.2.0',
			ageS: 12,
			alive: true,
			detail: { tick_s: 60, sources: 1, current_job: null }
		},
		{
			name: 'pruner',
			version: '0.1.0',
			ageS: 40,
			alive: true,
			detail: { tick_s: 60, enabled: true, current_job: null }
		},
		{
			name: 'fuposta-ingestor',
			version: '0.4.0',
			ageS: 3,
			alive: true,
			health: 'fresh',
			detail: { tick_s: 60, h3_mode: 'light' }
		}
	],
	tables: [
		{ name: 'km_positions', rows: 56000, latestFixtime: '2026-05-10T11:59:00Z', written: 1000 },
		{ name: 'km_pruned', rows: 20456, latestFixtime: '2026-05-10T11:58:00Z', written: 500 },
		{ name: 'km_h3_agg', rows: 4825, latestFixtime: '2026-05-10T11:00:00Z', written: 90 }
	],
	connections: { working: 2, failing: 0 },
	phones: { enabled: 0, pending: 0 },
	devices: {
		enabled: 5,
		withData: 4,
		loaderDone: 4,
		prunerDone: 4,
		loadedFrac: 1,
		prunedFrac: 1,
		h3Enabled: 2,
		h3Behind: 0
	}
};
const n = (v: number) => v.toLocaleString('en-CH');
const row = (rows: { label: string; value: string }[], label: string) =>
	rows.find((r) => r.label === label)?.value;

describe('write rate', () => {
	it('is the rows written per minute over the window', () => {
		let s: FlowSample[] = [];
		s = pushSample(s, status.tables, 0);
		expect(writeRate(s, 'km_positions')).toBeNull();
		s = pushSample(s, [{ ...status.tables[0], written: 1100 }], 30_000);
		expect(writeRate(s, 'km_positions')).toBe(200);
		expect(writeRate(s, 'km_pruned')).toBeNull();
	});

	it('drops samples older than the window and ignores a counter reset', () => {
		let s = pushSample([], status.tables, 0);
		s = pushSample(s, [{ ...status.tables[0], written: 1300 }], 50_000);
		s = pushSample(s, [{ ...status.tables[0], written: 1400 }], 80_000);
		expect(s.map((x) => x.t)).toEqual([50_000, 80_000]);
		expect(writeRate(s, 'km_positions')).toBe(200);
		s = pushSample(s, [{ ...status.tables[0], written: 5 }], 90_000);
		expect(writeRate(s, 'km_positions')).toBeNull();
	});
});

describe('buildFlow', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(NOW));
	});
	afterEach(() => vi.useRealTimers());

	it('lists the source and each worker with its store', () => {
		const flow = buildFlow(status, []);
		expect(flow.map((s) => s.title)).toEqual(['Data sources', 'Loader', 'Pruner', 'H3 ingestor']);
		expect(flow.map((s) => s.state)).toEqual(['ok', 'ok', 'ok', 'ok']);
		expect(flow[0].rows).toEqual([
			{ label: 'Traccar', value: '2' },
			{ label: 'Phones', value: '0' }
		]);
		expect(flow[1].rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
			'Last run: 12s ago',
			'Rate: —',
			`Input cache: ${n(56000)} positions`,
			'Newest: 1m ago',
			'History: 100% loaded',
			'Remaining: none',
			'Devices: 5',
			'Workers: —',
			': ',
			': '
		]);
		// every worker station has the same slots in the same order, so labels line up
		const slots = (i: number) => flow[i].rows.map((r) => r.label || '·');
		expect(slots(1).length).toBe(slots(2).length);
		expect(slots(2).length).toBe(slots(3).length);
		expect(slots(3)).toEqual([
			'Last run',
			'Rate',
			'H3 database',
			'Newest',
			'·',
			'Remaining',
			'Devices',
			'Workers',
			'Detail',
			'·'
		]);
		expect(flow[1]).toMatchObject({ word: 'on schedule', internal: 'loader 0.2.0, every 60 s' });
		expect(flow[2].feeds).toBe('Map, Replay, Share links');
		expect(row(flow[3].rows, 'H3 database')).toBe(`${n(4825)} rows`);
		expect(row(flow[3].rows, 'Detail')).toBe('light');
		expect(flow[3]).toMatchObject({ word: 'on schedule', feeds: 'Statistics' });
	});

	it('shows the rate and marks the station as flowing', () => {
		let s = pushSample([], status.tables, 0);
		s = pushSample(s, [{ ...status.tables[1], written: 620 }], 60_000);
		const flow = buildFlow(status, s);
		expect(row(flow[2].rows, 'Rate')).toBe('120/min');
		expect(flow[2].flowing).toBe(true);
		expect(flow[1].flowing).toBe(false);
	});

	describe('data sources station', () => {
		const src = (
			connections: PipelineStatus['connections'],
			phones: PipelineStatus['phones']
		) => buildFlow({ ...status, connections, phones }, [])[0];
		const labels = (rows: { label: string }[]) => rows.map((r) => r.label);

		it('reads off and "none connected" with nothing set up', () => {
			const s = src({ working: 0, failing: 0 }, { enabled: 0, pending: 0 });
			expect(s).toMatchObject({
				title: 'Data sources',
				state: 'off',
				word: 'none connected',
				href: '/settings/connections'
			});
			expect(s.rows).toEqual([
				{ label: 'Traccar', value: '0' },
				{ label: 'Phones', value: '0' }
			]);
			const flow = buildFlow(
				{ ...status, connections: { working: 0, failing: 0 }, phones: { enabled: 0, pending: 0 } },
				[]
			);
			expect(linkState(flow[0], flow[1])).toBe('off');
			expect(linkState(flow[1], flow[2])).toBe('ok');
		});

		it('is ok with Traccar only, without a Failing row', () => {
			const s = src({ working: 2, failing: 0 }, { enabled: 0, pending: 0 });
			expect(s).toMatchObject({ state: 'ok', word: '' });
			expect(labels(s.rows)).toEqual(['Traccar', 'Phones']);
			expect(s.rows[0].value).toBe('2');
		});

		it('is ok with phones only, and shows pending only when there are any', () => {
			const s = src({ working: 0, failing: 0 }, { enabled: 3, pending: 0 });
			expect(s).toMatchObject({ state: 'ok', word: '' });
			expect(s.rows).toEqual([
				{ label: 'Traccar', value: '0' },
				{ label: 'Phones', value: '3' }
			]);
			const p = src({ working: 0, failing: 0 }, { enabled: 3, pending: 2 });
			expect(p.rows[2]).toEqual({ label: 'Pending', value: '2' });
		});

		it('warns on a failing Traccar connection while something works; off when only failing', () => {
			const s = src({ working: 1, failing: 1 }, { enabled: 2, pending: 1 });
			expect(s.state).toBe('warn');
			expect(s.rows).toEqual([
				{ label: 'Traccar', value: '1' },
				{ label: 'Failing', value: '1', tone: 'off' },
				{ label: 'Phones', value: '2' },
				{ label: 'Pending', value: '1' }
			]);
			expect(src({ working: 0, failing: 1 }, { enabled: 0, pending: 0 })).toMatchObject({
				state: 'off',
				word: 'failing'
			});
		});
	});

	it('says what remains while history is caught up', () => {
		const flow = buildFlow(
			{
				...status,
				devices: { ...status.devices, loaderDone: 2, loadedFrac: 0.876, h3Behind: 1 }
			},
			[]
		);
		expect(row(flow[1].rows, 'History')).toBe('87% loaded');
		expect(row(flow[1].rows, 'Remaining')).toBe('2 devices');
		expect(row(flow[2].rows, 'Remaining')).toBe('none');
		expect(row(flow[3].rows, 'Remaining')).toBe('1 device');
	});

	it('shows the H3 ingestor grey with "Statistics off" while no device has Statistics on', () => {
		const w = status.workers;
		const off = buildFlow({ ...status, devices: { ...status.devices, h3Enabled: 0 } }, []);
		expect(off[3]).toMatchObject({ state: 'off', word: 'Statistics off' });
		const dead = buildFlow(
			{
				...status,
				workers: [w[0], w[1], { ...w[2], alive: false }],
				devices: { ...status.devices, h3Enabled: 0 }
			},
			[]
		);
		expect(dead[3]).toMatchObject({ state: 'off', word: 'not responding' });
		expect(buildFlow(status, [])[3]).toMatchObject({ state: 'ok', word: 'on schedule' });
	});

	it('shows a pruner switched off, a running job, and a worker delayed, silent or missing', () => {
		const w = status.workers;
		const paused = buildFlow(
			{ ...status, workers: [w[0], { ...w[1], detail: { tick_s: 60, enabled: false } }, w[2]] },
			[]
		);
		expect(paused[2]).toMatchObject({ state: 'warn', word: 'switched off' });

		const busy = buildFlow(
			{ ...status, workers: [w[0], { ...w[1], detail: { ...w[1].detail, current_job: 7 } }, w[2]] },
			[]
		);
		expect(busy[2].busy).toBe(true);
		expect(row(busy[2].rows, 'Job')).toBe('#7');

		const gone = buildFlow({ ...status, workers: [{ ...w[0], alive: false }, w[1]] }, []);
		expect(gone[1]).toMatchObject({ state: 'off', word: 'not responding' });
		expect(gone[1].rows[0]).toEqual({ label: 'Last run', value: '12s ago', tone: 'off' });
		expect(gone[3]).toMatchObject({ state: 'off', word: 'not started' });

		const late = buildFlow({ ...status, workers: [{ ...w[0], ageS: 130 }, w[1], w[2]] }, []);
		expect(late[1]).toMatchObject({ state: 'warn', word: 'delayed' });
		expect(late[1].rows[0]).toEqual({ label: 'Last run', value: '2m ago', tone: 'warn' });
	});
});

describe('Newest lag', () => {
	const withLimits = (prunedLatest: string): PipelineStatus => ({
		...status,
		workers: status.workers.map((w) =>
			w.name.startsWith('pruner')
				? { ...w, detail: { ...w.detail, keepalive_s: 3840, holdback_s: 300 } }
				: w
		),
		tables: status.tables.map((t) =>
			t.name === 'km_pruned' ? { ...t, latestFixtime: prunedLatest } : t
		)
	});

	it('judges by the limit the workers report, and says why', () => {
		// input cache newest 11:59; limit 3840 + 300 + 2 x 60 = 4260 s = 71 min
		const onTime = buildFlow(withLimits('2026-05-10T10:50:00Z'), []);
		const r = onTime[2].rows.find((x) => x.label === 'Newest')!;
		expect(r.tone).toBeUndefined();
		expect(r.value).toMatch(/, on time$/);
		expect(r.title).toBe(
			'On time up to 71 min behind the input cache: a point is kept at least every 64 min, 5 min after the fix at the earliest, by a run every 60 s.'
		);
		const late = buildFlow(withLimits('2026-05-10T09:30:00Z'), []);
		const l = late[2].rows.find((x) => x.label === 'Newest')!;
		expect(l.tone).toBe('warn');
		expect(l.value).toMatch(/, 2 h 29 min behind$/);
		const far = buildFlow(withLimits('2026-03-11T11:59:00Z'), []);
		expect(far[2].rows.find((x) => x.label === 'Newest')!.value).toMatch(/, 60 d behind$/);
	});

	it('has no limit when the workers do not report one', () => {
		const flow = buildFlow(status, []);
		const r = flow[2].rows.find((x) => x.label === 'Newest')!;
		expect(r.title).toBeUndefined();
		expect(r.tone).toBeUndefined();
	});

	it('judges the H3 database against the pruned positions by the ingestor run', () => {
		const flow = buildFlow({ ...status, devices: { ...status.devices, h3Enabled: 4 } }, []);
		const r = flow[3].rows.find((x) => x.label === 'Newest')!;
		expect(r.title).toBe(
			'On time up to 2 min behind the pruned positions: the ingestor reads them once per run, every 60 s.'
		);
	});

	it('does not judge the H3 database while a device with data is not in the statistics', () => {
		const flow = buildFlow({ ...status, devices: { ...status.devices, h3Enabled: 1, withData: 3 } }, []);
		expect(flow[3].rows.find((x) => x.label === 'Newest')!.title).toBeUndefined();
	});
});

describe('Workers and Remaking rows', () => {
	const row = (rows: { label: string; value: string; tone?: string }[], label: string) =>
		rows.find((r) => r.label === label);
	const withDetail = (detail: Record<string, unknown>): PipelineStatus => ({
		...status,
		workers: status.workers.map((w) =>
			w.name === 'pruner' ? { ...w, detail: { ...w.detail, ...detail } } : w
		)
	});

	it('shows busy slots, and a unit past the stall limit in the warning colour', () => {
		let flow = buildFlow(withDetail({ busy: 3, slots: 10, oldest_s: 120, stall_s: 1800 }), []);
		expect(row(flow[2].rows, 'Workers')?.value).toBe('3 of 10 busy');
		expect(row(flow[2].rows, 'Workers')?.tone).toBeUndefined();
		flow = buildFlow(withDetail({ busy: 3, slots: 10, oldest_s: 2400, stall_s: 1800 }), []);
		expect(row(flow[2].rows, 'Workers')).toMatchObject({
			value: '3 of 10 busy, one for 40 min',
			tone: 'warn'
		});
	});

	it('shows a rules merge with the cells left and the time left at the current pace', () => {
		const h3 = { rules: '2', state: 'rolling' as const, queue: 6000, failed: 0 };
		let samples = pushSample([], status.tables, 0, 7200);
		samples = pushSample(samples, status.tables, 60_000, 6000);
		expect(drainRate(samples)).toBe(20);
		const flow = buildFlow({ ...status, h3 }, samples);
		expect(row(flow[3].rows, 'Remaking')).toMatchObject({
			value: `rules 2: ${n(6000)} cells left, about 5 min`,
			tone: 'warn'
		});
	});

	it('marks cells set aside after failing, and is empty with nothing to do', () => {
		const flow = buildFlow(
			{ ...status, h3: { rules: '2', state: 'done', queue: 0, failed: 2 } },
			[]
		);
		expect(row(flow[3].rows, 'Remaking')).toMatchObject({
			value: '0 cells left, 2 set aside',
			tone: 'off'
		});
		const idle = buildFlow({ ...status, h3: { rules: '2', state: 'done', queue: 0, failed: 0 } }, []);
		expect(row(idle[3].rows, 'Remaking')).toBeUndefined();
	});
});
