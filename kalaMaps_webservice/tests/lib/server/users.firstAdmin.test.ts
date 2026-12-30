import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => ({ list: [] as string[], insert: { rowCount: 0, rows: [] as unknown[] } }));
vi.mock('../../../src/lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn(async (fn: (c: unknown) => Promise<unknown>) =>
		fn({
			query: async (text: string) => {
				calls.list.push(text);
				return text.includes('INSERT') ? calls.insert : { rowCount: 1, rows: [] };
			}
		})
	)
}));

import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import { createFirstAdmin, upsertOidcUser } from '../../../src/lib/server/users';

describe('createFirstAdmin', () => {
	beforeEach(() => {
		calls.list.length = 0;
	});

	it('returns the new id after the lock and the conditional insert', async () => {
		calls.insert = { rowCount: 1, rows: [{ id: '4' }] };
		expect(await createFirstAdmin('root', 'hash')).toBe(4);
		expect(calls.list[0]).toContain('pg_advisory_xact_lock');
		expect(calls.list[1]).toContain('WHERE NOT EXISTS (SELECT 1 FROM km_users)');
	});

	it('returns null when a user already exists (insert yields no row)', async () => {
		calls.insert = { rowCount: 0, rows: [] };
		expect(await createFirstAdmin('root', 'hash')).toBeNull();
	});
});

describe('upsertOidcUser on an empty km_users', () => {
	it('counts and inserts under the first-user lock, and the first account is admin', async () => {
		calls.list.length = 0;
		vi.mocked(kmQuery).mockResolvedValueOnce({ rowCount: 1, rows: [{ n: 0 }] } as never);
		const profile = { issuer: 'https://t', sub: '5', name: 'n', email: 'e' };
		let insertParams: unknown[] = [];
		const { kmTransaction } = await import('../../../src/lib/server/storage/kalamapsDb');
		vi.mocked(kmTransaction).mockImplementationOnce(async (fn) =>
			fn({
				query: async (text: string, params?: unknown[]) => {
					calls.list.push(text);
					if (text.includes('count(*)')) return { rowCount: 1, rows: [{ n: 0 }] };
					insertParams = params ?? [];
					return { rowCount: 1, rows: [{ id: '9', disabled: false, created: true }] };
				}
			} as never)
		);
		const r = await upsertOidcUser(profile, false);
		expect(calls.list[0]).toContain('pg_advisory_xact_lock');
		expect(insertParams[3]).toBe(true); // is_admin
		expect(r).toEqual({ id: 9, disabled: false, expired: false, created: true });
	});
});
