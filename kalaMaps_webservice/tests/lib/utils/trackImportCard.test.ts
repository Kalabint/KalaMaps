import { describe, expect, it } from 'vitest';
import type { FileStatus } from '$lib/shared/trackImport';
import { facts, lineInto, wayOf } from '$lib/utils/trackImport/card';

const line = (status: FileStatus, points?: number) => {
	const way = wayOf(status, { points });
	return [1, 2].map((i) => {
		const l = lineInto(way, i);
		return l.pipe + (l.flowing ? ' flowing' : '');
	});
};

describe('a file on its way', () => {
	it('lights the line it is on, and only that one', () => {
		expect(line('uploading')).toEqual(['ok flowing', 'off']);
		expect(line('stored')).toEqual(['ok flowing', 'off']);
		expect(line('checking')).toEqual(['ok flowing', 'off']);
		for (const s of ['go', 'loading', 'remove', 'removing'] as const)
			expect(line(s, 5)).toEqual(['ok', 'ok flowing']);
	});

	it('is grey ahead and green behind when it rests', () => {
		expect(line('checked', 5)).toEqual(['ok', 'off']);
		expect(line('removed', 5)).toEqual(['ok', 'off']);
		expect(line('loaded', 5)).toEqual(['ok', 'ok']);
		expect(wayOf('removed', {}).note).toBe('Taken out');
	});

	it('stops a failure at the check, or at the import of a checked file', () => {
		expect(wayOf('failed', {}).at).toBe(1);
		expect(line('failed')).toEqual(['warn', 'off']);
		expect(wayOf('failed', { points: 0 }).at).toBe(2);
		expect(line('failed', 5)).toEqual(['ok', 'warn']);
	});
});

describe('what the check found', () => {
	const labels = (c: Parameters<typeof facts>[0]) =>
		facts(c)
			.flat()
			.map((f) => f.label);

	it('has no rows before the check', () => {
		expect(facts({ format: 'GPX 1.1' })).toEqual([]);
	});

	it('leaves out what says nothing', () => {
		const c = { points: 3, km: 1.25, first: 0, last: 60_000, tracks: 1, added: 3, present: 0 };
		expect(labels({ ...c, skipped: {}, archived: 0 })).toEqual([
			'Points',
			'Distance',
			'From',
			'To',
			'New'
		]);
		expect(labels({ points: 0, km: 0, first: null, last: null, tracks: null })).toEqual(['Points']);
	});

	it('says that nothing is new, and why rows are missing', () => {
		const rows = facts({
			points: 4,
			tracks: 2,
			added: 0,
			present: 1200,
			skipped: { noTime: 2, odd: 1 },
			archived: 7
		});
		const row = (label: string) => rows.flat().find((r) => r.label === label)?.value;
		expect(row('New')).toBe('0');
		expect(row('Already there')).toBe('1,200');
		expect(row('Tracks')).toBe('2');
		expect(row('Skipped')).toBe('2 without a time, 1 odd');
		expect(row('Left out')).toMatch(/^7:/);
	});
});
