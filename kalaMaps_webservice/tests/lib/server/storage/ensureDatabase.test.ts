import { describe, it, expect, vi, beforeEach } from 'vitest';

// A fake pg that records which database each client signs in to; `refuse` makes the sign-in
// to a database fail with that SQLSTATE.
const h = vi.hoisted(() => ({
	connected: [] as string[],
	queries: [] as string[],
	refuse: {} as Record<string, string>
}));

vi.mock('pg', () => {
	class Client {
		constructor(private config: { database: string }) {}
		connect = async () => {
			const { database } = this.config;
			h.connected.push(database);
			const code = h.refuse[database];
			if (code) throw Object.assign(new Error(`refused ${database}`), { code });
		};
		query = async (sql: string) => {
			h.queries.push(sql);
			return { rows: [], rowCount: 0 };
		};
		end = async () => {};
	}
	return { default: { Client, Pool: class {} } };
});

import { ensureDatabaseExists } from '$lib/server/storage/kalamapsDb';

beforeEach(() => {
	h.connected = [];
	h.queries = [];
	h.refuse = {};
});

describe('ensureDatabaseExists', () => {
	it('asks nothing of postgres while its own database answers', async () => {
		await ensureDatabaseExists();
		expect(h.connected).toEqual(['kalamaps_db']);
		expect(h.queries).toEqual([]);
	});

	it('creates a missing database by way of postgres', async () => {
		h.refuse = { kalamaps_db: '3D000' };
		await ensureDatabaseExists();
		expect(h.connected).toEqual(['kalamaps_db', 'postgres']);
		expect(h.queries.at(-1)).toBe('CREATE DATABASE "kalamaps_db"');
	});

	it('passes any other refusal on', async () => {
		h.refuse = { kalamaps_db: '28P01' };
		await expect(ensureDatabaseExists()).rejects.toThrow('refused kalamaps_db');
		expect(h.connected).toEqual(['kalamaps_db']);
	});
});
