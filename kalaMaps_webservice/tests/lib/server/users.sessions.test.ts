import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	// the transaction runs against a client whose queries are the same recorded kmQuery mock
	kmTransaction: vi.fn(async (fn: (c: unknown) => Promise<unknown>) =>
		fn({
			query: (text: string, params?: unknown[]) =>
				(globalThis as { __kmq?: (t: string, p?: unknown[]) => unknown }).__kmq!(text, params)
		})
	)
}));

const endShares = vi.fn();
vi.mock('../../../src/lib/server/security/shareToken', () => ({
	endSharesWithoutRight: (id: number) => endShares(id)
}));

import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import * as users from '../../../src/lib/server/users';

const kmQueryMock = vi.mocked(kmQuery);
(globalThis as { __kmq?: unknown }).__kmq = (t: string, p?: unknown[]) => kmQuery(t, p);
const base = {
	name: 'N',
	email: '',
	isAdmin: false,
	disabled: false,
	expiresAt: null as Date | null,
	readonly: false
};
const deletes = () =>
	kmQueryMock.mock.calls.filter((c) => String(c[0]).includes('DELETE FROM km_sessions'));

beforeEach(() => {
	kmQueryMock.mockReset();
	kmQueryMock.mockResolvedValue({ rowCount: 1, rows: [] } as never);
});

describe('updateUser and sessions', () => {
	it('disabling deletes the user sessions', async () => {
		await users.updateUser(4, { ...base, disabled: true });
		expect(deletes()).toHaveLength(1);
		expect(deletes()[0][1]).toEqual([4]);
	});

	it('a past expiry deletes them, a future one does not', async () => {
		await users.updateUser(4, { ...base, expiresAt: new Date(Date.now() - 1000) });
		expect(deletes()).toHaveLength(1);
		kmQueryMock.mockClear();
		await users.updateUser(4, { ...base, expiresAt: new Date(Date.now() + 86_400_000) });
		expect(deletes()).toHaveLength(0);
	});

	it('a password write still deletes them', async () => {
		await users.updateUser(4, { ...base, passwordHash: 'h' });
		expect(deletes()).toHaveLength(1);
	});

	it('a plain edit of an active account leaves them alone', async () => {
		await users.updateUser(4, base);
		expect(deletes()).toHaveLength(0);
	});

	it('an account that had already expired on its own loses them when its expiry is extended', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ was_blocked: true }] } as never);
		await users.updateUser(4, { ...base, expiresAt: new Date(Date.now() + 86_400_000) });
		expect(deletes()).toHaveLength(1);
		kmQueryMock.mockClear();
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ was_blocked: true }] } as never);
		await users.updateUser(4, { ...base, expiresAt: null });
		expect(deletes()).toHaveLength(1);
	});

	it('an account that was disabled loses old sessions when it is re-enabled', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ was_blocked: true }] } as never);
		await users.updateUser(4, { ...base, disabled: false });
		expect(deletes()).toHaveLength(1);
	});

	it('writes the user and deletes the sessions in one transaction', async () => {
		const { kmTransaction } = await import('../../../src/lib/server/storage/kalamapsDb');
		const g = globalThis as { __kmq?: unknown };
		const original = g.__kmq;
		const inTx: string[] = [];
		// the transaction client's own recorder: what ran through it, not through kmQuery
		g.__kmq = (t: string) => {
			inTx.push(t.replace(/\s+/g, ' '));
			return { rowCount: 1, rows: [{ was_blocked: false }] };
		};
		try {
			vi.mocked(kmTransaction).mockClear();
			kmQueryMock.mockClear();
			await users.updateUser(4, { ...base, disabled: true });
			expect(kmTransaction).toHaveBeenCalledTimes(1);
			expect(kmQueryMock).not.toHaveBeenCalled();
			expect(inTx).toHaveLength(4);
			expect(inTx[0]).toMatch(/^WITH prev AS .* UPDATE km_users/);
			expect(inTx[1]).toContain('DELETE FROM km_sessions');
			expect(inTx[2]).toContain('DELETE FROM km_api_keys');
			expect(inTx[3]).toContain('UPDATE km_share_tokens SET revoked_at = now()');
			expect(endShares).toHaveBeenCalledWith(4);
		} finally {
			g.__kmq = original;
		}
	});

	it('reads the previous expiry in the same statement as the write', async () => {
		await users.updateUser(4, base);
		expect(String(kmQueryMock.mock.calls[0][0])).toMatch(/WITH prev AS .*UPDATE km_users/s);
	});

	it('an extension of a still-valid expiry leaves them alone', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{ was_blocked: false }] } as never);
		await users.updateUser(4, { ...base, expiresAt: new Date(Date.now() + 86_400_000) });
		expect(deletes()).toHaveLength(0);
	});

	it('has no second disable path that skips the delete', () => {
		expect('setUserDisabled' in users).toBe(false);
	});
});
