import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn()
}));

import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import * as users from '../../../src/lib/server/users';

const kmQueryMock = vi.mocked(kmQuery);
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

	it('has no second disable path that skips the delete', () => {
		expect('setUserDisabled' in users).toBe(false);
	});
});
