import { describe, it, expect } from 'vitest';
import {
	activeJobsOf,
	dayStart,
	deviceChoices,
	deviceCount,
	fetchParams,
	prunerParams,
	rebuildQuestion
} from '$lib/utils/jobInputs';

const local = (y: number, m: number, d: number) => new Date(y, m - 1, d);
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

describe('deviceChoices', () => {
	it('lists one server by name only, sorted', () => {
		const c = deviceChoices([
			{ serverId: 'a', id: 2, name: 'Van', disabled: false },
			{ serverId: 'a', id: 1, name: 'Bike', disabled: true }
		]);
		expect(c).toEqual([
			{ id: 1, name: 'Bike', disabled: true, count: 1 },
			{ id: 2, name: 'Van', disabled: false, count: 1 }
		]);
	});

	it('names the server with several servers and merges a shared number', () => {
		const c = deviceChoices(
			[
				{ serverId: 'a', id: 1, name: 'Test tracker', disabled: false },
				{ serverId: 'b', id: 1, name: 'Other tracker', disabled: true },
				{ serverId: 'b', id: 2, name: 'Spare', disabled: false }
			],
			{ a: 'Main' }
		);
		expect(c).toEqual([
			{ id: 2, name: 'Spare (b)', disabled: false, count: 1 },
			{ id: 1, name: 'Test tracker (Main) / Other tracker (b)', disabled: false, count: 2 }
		]);
		expect(deviceCount(c, [1])).toBe(2);
		expect(deviceCount(c, [1, 2])).toBe(3);
		expect(deviceCount(c, [])).toBe(0);
	});
});

describe('prunerParams', () => {
	it('keeps an empty job empty', () => {
		expect(prunerParams('', [])).toEqual({});
	});
	it('sends the local day start in epoch seconds and sorted numbers', () => {
		expect(prunerParams('2026-05-01', [47, 12])).toEqual({
			from_fixtime: local(2026, 5, 1).getTime() / 1000,
			device_ids: [12, 47]
		});
	});
	it('ignores a malformed day', () => {
		expect(dayStart('01.05.2026')).toBeUndefined();
		expect(prunerParams('01.05.2026', [])).toEqual({});
	});
});

describe('fetchParams', () => {
	const now = local(2026, 6, 15);
	it('keeps an empty job empty', () => {
		expect(fetchParams('', '', [], now)).toEqual({ params: {} });
	});
	it('reads the whole history instead of the dates', () => {
		expect(fetchParams('2026-05-01', '2026-05-31', [7, 3], now, true)).toEqual({
			params: { full_history: true, device_ids: [3, 7] }
		});
	});
	it('sends ISO instants with the To day included', () => {
		expect(fetchParams('2026-05-01', '2026-05-31', [3], now)).toEqual({
			params: { from: iso(local(2026, 5, 1)), to: iso(local(2026, 6, 1)), device_ids: [3] }
		});
	});
	it('leaves out a To day that has not ended', () => {
		expect(fetchParams('2026-06-01', '2026-06-15', [], now)).toEqual({
			params: { from: iso(local(2026, 6, 1)) }
		});
	});
	it('refuses a start after the end', () => {
		expect(fetchParams('2026-05-02', '2026-05-01', [], now)).toHaveProperty('error');
	});
});

describe('rebuildQuestion', () => {
	it('names all devices and the beginning when empty', () => {
		const q = rebuildQuestion('', 0);
		expect(q.title).toBe('Rebuild the thinned positions of all devices from the beginning?');
		expect(q.body).toContain('what is no longer in it is lost');
	});
	it('names the date and the device count', () => {
		const q = rebuildQuestion('2026-05-01', 2);
		expect(q.title).toBe('Rebuild the thinned positions of 2 devices from 1 May 2026?');
		expect(q.body).toContain('from 1 May 2026 on that are still in the input cache are built again');
		expect(rebuildQuestion('', 1).title).toContain('of 1 device from');
	});
});

describe('activeJobsOf', () => {
	it("keeps the service's queued and running jobs only", () => {
		const jobs = [
			{ kind: 'loader.fetch', status: 'running' },
			{ kind: 'loader.fetch', status: 'queued' },
			{ kind: 'loader.fetch', status: 'done' },
			{ kind: 'pruner.reprune', status: 'running' },
			{ kind: 'loaderx.fetch', status: 'running' }
		];
		expect(activeJobsOf(jobs, 'loader')).toEqual(jobs.slice(0, 2));
		expect(activeJobsOf(jobs, 'fuposta')).toEqual([]);
	});
});
