import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({
	front: 0,
	calls: [] as { sql: string; params: unknown[] }[]
}));

vi.mock('pg', () => {
	const query = async (sql: string, params: unknown[] = []) => {
		h.calls.push({ sql, params });
		if (/max\(fixtime\)/.test(sql)) return { rows: [{ front: h.front }], rowCount: 1 };
		return { rows: /fixtime <= \$4/.test(sql) ? [] : [{ n: 1 }], rowCount: 1 };
	};
	class Pool {
		on() {}
		query = query;
		connect = async () => ({ query, release() {}, processID: 1 });
	}
	class Client {
		connect = async () => {};
		query = async () => ({ rows: [], rowCount: 1 });
		end = async () => {};
	}
	return { default: { Pool, Client } };
});

import { queryLiveTail } from '$lib/server/storage/kalamapsDb';

describe('queryLiveTail', () => {
	it('reads nothing past the end asked for, however far the archive goes', async () => {
		const day = 24 * 3_600_000;
		const to = Date.parse('2026-01-02T00:00:00Z');
		h.front = to + day;
		await queryLiveTail('s', 1, to - 1000, new Date(to));
		const ends = h.calls
			.filter((c) => /fixtime <= \$4/.test(c.sql))
			.map((c) => Date.parse(c.params[3] as string));
		expect(ends.length).toBeGreaterThan(0);
		for (const end of ends) expect(end).toBeLessThanOrEqual(to);
	});
});
