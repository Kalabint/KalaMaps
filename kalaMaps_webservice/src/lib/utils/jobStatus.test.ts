import { describe, expect, it } from 'vitest';
import {
	conflictText,
	isAutomatic,
	jobOutcome,
	jobStateText,
	jobSubject,
	jobsAhead,
	listedJobs,
	type JobLike
} from './jobStatus';

const job = (o: Partial<JobLike> & { id: number }): JobLike => ({
	kind: 'loader.fetch',
	status: 'queued',
	params: {},
	requestedBy: 1,
	...o
});
const name: Record<number, string> = { 1: 'Phone 1', 2: 'Phone 2', 55: 'Phone 55' };

describe('isAutomatic', () => {
	it('marks recon, late recovery and system-queued jobs', () => {
		expect(isAutomatic(job({ id: 1, params: { recon: true } }))).toBe(true);
		expect(isAutomatic(job({ id: 1, params: { late_recovery: true } }))).toBe(true);
		expect(isAutomatic(job({ id: 1, requestedBy: null }))).toBe(true);
	});
	it('leaves a user job manual whatever its params', () => {
		expect(isAutomatic(job({ id: 1, params: { device_ids: [55] } }))).toBe(false);
	});
});

describe('jobsAhead', () => {
	const active = [
		job({ id: 5, status: 'running' }),
		job({ id: 6 }),
		job({ id: 8 }),
		job({ id: 7, kind: 'pruner.run' })
	];
	it('lists the running job and earlier queued ones of the same kind only', () => {
		expect(jobsAhead(job({ id: 8 }), active).map((j) => j.id)).toEqual([5, 6]);
	});
	it('does not put a later queued job ahead', () => {
		expect(jobsAhead(job({ id: 6 }), active).map((j) => j.id)).toEqual([5]);
	});
	it('puts nothing ahead of a running job', () => {
		expect(jobsAhead(active[0], active)).toEqual([]);
	});
});

describe('jobStateText', () => {
	it('names the job it waits behind', () => {
		const active = [job({ id: 5, status: 'running' }), job({ id: 9 })];
		const t = jobStateText(active[1], active);
		expect(t).toContain('#9');
		expect(t).toContain('after #5');
	});
	it('names nothing when nothing is ahead', () => {
		expect(jobStateText(job({ id: 9 }), [job({ id: 9 })])).not.toContain('after');
	});
	it('shows progress of a running job', () => {
		expect(jobStateText(job({ id: 3, status: 'running', progress: { pct: 40 } }))).toContain('40%');
	});
});

describe('jobSubject', () => {
	it('calls a recon an automatic check of its device', () => {
		const s = jobSubject(job({ id: 1, params: { recon: true, device_ids: [55] } }), name);
		expect(s).toContain('automatic');
		expect(s).toContain('Phone 55');
	});
	it('names devices and the days of a manual fetch, the end day included', () => {
		const from = new Date(2026, 4, 1);
		const to = new Date(2026, 5, 4); // midnight after 3 June
		const s = jobSubject(
			job({
				id: 1,
				params: { device_ids: [1, 2], from: from.toISOString(), to: to.toISOString() }
			}),
			name
		);
		expect(s).toContain('Phone 1, Phone 2');
		expect(s).toContain('1 May 2026');
		expect(s).toContain('3 June 2026');
		expect(s).not.toContain('4 June');
	});
	it('says all devices and whole history when nothing is chosen', () => {
		const s = jobSubject(job({ id: 1, params: { full_history: true } }), name);
		expect(s).toContain('all devices');
		expect(s).toContain('whole history');
	});
	it('counts devices beyond two', () => {
		expect(jobSubject(job({ id: 1, params: { device_ids: [1, 2, 3] } }), name)).toContain(
			'3 devices'
		);
	});
	it('reads a pruner start date in epoch seconds', () => {
		const s = jobSubject(
			job({
				id: 1,
				kind: 'pruner.backfill',
				params: { from_fixtime: new Date(2026, 0, 2).getTime() / 1000 }
			}),
			name
		);
		expect(s).toContain('2 January 2026');
	});
});

describe('jobOutcome', () => {
	it('has none while the job is active', () => {
		expect(jobOutcome(job({ id: 1, status: 'running' }))).toBeNull();
		expect(jobOutcome(job({ id: 1 }))).toBeNull();
	});
	it('reports the positions a fetch added, with the app number format', () => {
		const o = jobOutcome(job({ id: 1, status: 'done', result: { inserted: 12345 } }))!;
		expect(o.tone).toBe('done');
		expect(o.text).toContain((12345).toLocaleString('en-CH'));
		expect(o.text).toContain('added');
	});
	it('reports a fetch that added nothing as a count, not as missing', () => {
		expect(jobOutcome(job({ id: 1, status: 'done', result: { inserted: 0 } }))!.text).toContain(
			'0'
		);
	});
	it('reads the failure reason', () => {
		const o = jobOutcome(job({ id: 1, status: 'failed', result: { error: 'boom' } }))!;
		expect(o.tone).toBe('failed');
		expect(o.text).toContain('boom');
	});
	it('does not invent a count when the result lacks one', () => {
		expect(jobOutcome(job({ id: 1, status: 'done', result: {} }))!.text).not.toMatch(/\d/);
	});
	it('treats the statistics rebuild status succeeded as done', () => {
		const o = jobOutcome(
			job({ id: 1, kind: 'fuposta.rebuild', status: 'succeeded', result: { note: 'x' } })
		)!;
		expect(o.tone).toBe('done');
	});
	it('keeps what a cancelled fetch had added', () => {
		const o = jobOutcome(job({ id: 1, status: 'cancelled', result: { inserted: 7 } }))!;
		expect(o.tone).toBe('cancelled');
		expect(o.text).toContain('7');
	});
	it('reads pruner kept counts', () => {
		const o = jobOutcome(
			job({ id: 1, kind: 'pruner.backfill', status: 'done', result: { kept: 500, devices: 2 } })
		)!;
		expect(o.text).toContain('500');
	});
	it('names the parts a backfill left as they were, and none when there are none', () => {
		const out = (left: number) =>
			jobOutcome(
				job({ id: 1, kind: 'pruner.backfill', status: 'done', result: { kept: 500, left } })
			)!.text;
		expect(out(3)).toContain('3 parts left');
		expect(out(0)).not.toContain('left');
	});
});

describe('conflictText', () => {
	it('names the existing job', () => {
		const t = conflictText({ id: 42, status: 'queued' });
		expect(t).toContain('#42');
		expect(t).toContain('queued');
	});
});

describe('listedJobs', () => {
	const auto = (id: number) => job({ id, params: { recon: true }, requestedBy: null });
	it('always lists manual jobs and caps the automatic ones', () => {
		const active = [auto(1), auto(2), auto(3), auto(4), auto(5), job({ id: 6 })];
		const l = listedJobs(active);
		expect(l.shown.some((j) => j.id === 6)).toBe(true);
		expect(l.shown.filter(isAutomatic).length + l.moreAutomatic).toBe(5);
		expect(l.moreAutomatic).toBeGreaterThan(0);
	});
	it('leaves out the user own job', () => {
		expect(listedJobs([job({ id: 6 })], 6).shown).toEqual([]);
	});
});
