import { describe, it, expect, vi, beforeEach } from 'vitest';

// A fake pg pool: the SQL itself cannot run here (no database), so this pins
// what the function sends (the bead filter) and how it maps the row it gets back.
const h = vi.hoisted(() => ({
	calls: [] as { sql: string; params: unknown[] }[],
	row: {} as Record<string, string | null>
}));

vi.mock('pg', () => {
	class Pool {
		on() {}
		query = async (sql: string, params: unknown[]) => {
			h.calls.push({ sql, params });
			return { rows: [h.row], rowCount: 1 };
		};
	}
	class Client {
		connect = async () => {};
		query = async () => ({ rows: [], rowCount: 1 });
		end = async () => {};
	}
	return { default: { Pool, Client } };
});

import { resolveTripExtent } from '$lib/server/storage/kalamapsDb';

const AT = new Date('2026-03-01T12:00:00Z');
const iso = (d: Date) => d.toISOString();
// The first query on the pool is the schema bootstrap; the extent scans are the rest.
const scans = () => h.calls.filter((c) => c.sql.includes('FROM km_pruned'));

beforeEach(() => {
	h.calls = [];
});

describe('resolveTripExtent', () => {
	it('asks for the first and last row of the run that is not a dwell bead', () => {
		h.row = {};
		return resolveTripExtent('s1', 7, AT, 300).then(() => {
			const { sql } = scans()[0];
			expect(sql).toContain('t_log2');
			expect(sql).toMatch(/min\(fixtime\) FROM w WHERE t_log2 IS NULL/);
			expect(sql).toMatch(/max\(fixtime\) FROM w WHERE t_log2 IS NULL/);
			// Gaps are still measured over every row, beads included.
			expect(sql).toMatch(/lag\(fixtime\) OVER \(ORDER BY fixtime\) AS gap\s+FROM km_pruned/);
		});
	});

	it('returns the non-bead rows, not the run edges a parked bead opens', async () => {
		h.row = {
			run_start: '2026-03-01T11:50:00Z', // a keepalive bead before departure
			run_end: '2026-03-01T12:40:00Z',
			first_move: '2026-03-01T11:58:30Z',
			last_move: '2026-03-01T12:30:00Z',
			next_start: '2026-03-01T14:00:00Z',
			win_first: '2026-03-01T06:10:00Z',
			win_last: '2026-03-01T17:50:00Z'
		};
		const r = await resolveTripExtent('s1', 7, AT, 300);
		expect(r && [iso(r.from), iso(r.to), r.truncated]).toEqual([
			'2026-03-01T11:58:30.000Z',
			'2026-03-01T12:30:00.000Z',
			false
		]);
	});

	it('falls back to the run edges when the run holds only beads', async () => {
		h.row = {
			run_start: '2026-03-01T11:50:00Z',
			run_end: '2026-03-01T12:10:00Z',
			first_move: null,
			last_move: null,
			next_start: '2026-03-01T14:00:00Z',
			win_first: '2026-03-01T06:10:00Z',
			win_last: '2026-03-01T17:50:00Z'
		};
		const r = await resolveTripExtent('s1', 7, AT, 300);
		expect(r && [iso(r.from), iso(r.to)]).toEqual([
			'2026-03-01T11:50:00.000Z',
			'2026-03-01T12:10:00.000Z'
		]);
	});

	it('judges truncation and widening on the run edges, not the trimmed ones', async () => {
		// No next_start and a last row at the scan's far edge, so the run never
		// resolves: it widens through every step and the last one reports it.
		h.row = {
			run_start: '2026-03-01T11:00:00Z',
			run_end: '2026-03-01T17:59:00Z',
			first_move: '2026-03-01T11:05:00Z',
			last_move: '2026-03-01T12:00:00Z',
			next_start: null,
			win_first: '2026-03-01T06:00:00Z',
			win_last: '2026-03-05T00:00:00Z'
		};
		const r = await resolveTripExtent('s1', 7, AT, 300);
		expect(scans().length).toBe(3);
		expect(r?.truncated).toBe(true);
		expect(r && iso(r.to)).toBe('2026-03-01T12:00:00.000Z');
	});
});
