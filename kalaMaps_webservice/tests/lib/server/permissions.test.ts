import { describe, it, expect, vi, beforeEach } from 'vitest';

// requireDeviceAccess hits kalamaps_db only through kmQuery. The allow/block math
// is in Postgres, so we mock the DB edge and assert WIRING: how many queries run,
// in what order, and the SQL shape of the access check — a regression that drops
// the block (NOT EXISTS) clause changes that shape and fails here.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn()
}));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { requireDeviceAccess, requireStatsAccess } from '../../../src/lib/server/security/permissions';

const kmQueryMock = vi.mocked(kmQuery);

function flat(sql: string): string {
	return sql.replace(/\s+/g, ' ').trim();
}
function sqlOf(callIndex: number): string {
	return flat(kmQueryMock.mock.calls[callIndex][0] as string);
}

// Minimal App.Locals stand-in: requireDeviceAccess only reads locals.user.{id,isAdmin}.
function locals(user: { id: number; isAdmin: boolean }): App.Locals {
	return { user } as unknown as App.Locals;
}

beforeEach(() => {
	kmQueryMock.mockReset();
});

describe('requireDeviceAccess', () => {
	it('non-admin, unknown device: 403 (same as ungranted) after exactly one access query', async () => {
		// No grant row exists for a device that does not exist.
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);

		await expect(
			requireDeviceAccess(locals({ id: 1, isAdmin: false }), 'traccar', 999)
		).rejects.toMatchObject({ status: 403, body: { message: 'No access to this device' } });
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		expect(sqlOf(0)).toContain('FROM km_device_access');
		expect(sqlOf(0)).not.toContain('FROM km_devices');
	});

	it('admin, unknown device: 404 Unknown device', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);

		await expect(
			requireDeviceAccess(locals({ id: 1, isAdmin: true }), 'traccar', 999)
		).rejects.toMatchObject({ status: 404 });
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		expect(sqlOf(0)).toContain('FROM km_devices');
	});

	it('admin: passes after the existence check and runs NO access-check query', async () => {
		// Only the existence check should run; admins bypass the grant/block query.
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{}] } as never);

		await expect(
			requireDeviceAccess(locals({ id: 1, isAdmin: true }), 'traccar', 10)
		).resolves.toBeUndefined();

		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		// Defensive: no second query, and certainly not one doing allow/block math.
		const allSql = kmQueryMock.mock.calls.map((c) => flat(c[0] as string)).join(' | ');
		expect(allSql).not.toContain('km_device_access');
	});

	it('non-admin WITH access: one access query returns a row -> resolves', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{}] } as never); // has grant

		await expect(
			requireDeviceAccess(locals({ id: 7, isAdmin: false }), 'traccar', 10)
		).resolves.toBeUndefined();

		expect(kmQueryMock).toHaveBeenCalledTimes(1);

		// The access check is the deny-overrides query: allow grant AND NOT EXISTS block.
		const accessSql = sqlOf(0);
		expect(accessSql).toContain('FROM km_device_access');
		expect(accessSql).toContain("kind = 'allow'");
		expect(accessSql).toContain('NOT EXISTS');
		expect(accessSql).toContain("kind = 'block'");
		expect(kmQueryMock.mock.calls[0][1]).toEqual([7, 'traccar', 10]);
	});

	it('non-admin WITHOUT access: access query empty -> throws 403', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never); // no grant (or blocked)

		await expect(
			requireDeviceAccess(locals({ id: 7, isAdmin: false }), 'traccar', 10)
		).rejects.toMatchObject({ status: 403 });

		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});
});

describe('requireStatsAccess', () => {
	it('lets an admin through without a query', async () => {
		await expect(
			requireStatsAccess(locals({ id: 1, isAdmin: true }))
		).resolves.toBeUndefined();
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('lets a user with an effective grant through', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [{ server_id: 'traccar', device_id: '10' }]
		} as never);
		await expect(
			requireStatsAccess(locals({ id: 7, isAdmin: false }))
		).resolves.toBeUndefined();
		// allow EXCEPT block, so a blocked device does not count as a grant
		expect(sqlOf(0)).toContain("kind = 'allow'");
		expect(sqlOf(0)).toContain('EXCEPT');
		expect(kmQueryMock.mock.calls[0][1]).toEqual([7]);
	});

	it('throws 403 for a user whose grant set is empty (none, or all blocked)', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		await expect(requireStatsAccess(locals({ id: 7, isAdmin: false }))).rejects.toMatchObject({
			status: 403
		});
	});
});
