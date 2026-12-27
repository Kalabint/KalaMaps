import { describe, it, expect, vi, beforeEach } from 'vitest';

// devices.ts reaches kalamaps_db only through kmQuery. The allow/block math runs
// in Postgres (EXCEPT / NOT EXISTS), so a kmQuery mock cannot exercise the set
// arithmetic — instead we mock the DB edge and assert the WIRING: the SQL SHAPE
// and params each function issues. A regression that drops the block-scoping
// (e.g. an unscoped DELETE, or a missing EXCEPT) changes that shape and fails here.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn()
}));

const endShares = vi.fn();
vi.mock('$lib/server/security/shareToken', () => ({ endSharesWithoutRight: (id: number) => endShares(id) }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import {
	getUserDeviceRefs,
	setUserDevices,
	setUserDeviceBlock,
	importDevicesForUser,
	listPhones
} from '../../../src/lib/server/devices';

const kmQueryMock = vi.mocked(kmQuery);

// Collapse runs of whitespace so SQL assertions are insensitive to the source's
// line-wrapping / indentation (the queries are multi-line template strings).
function flat(sql: string): string {
	return sql.replace(/\s+/g, ' ').trim();
}
function sqlOf(callIndex: number): string {
	return flat(kmQueryMock.mock.calls[callIndex][0] as string);
}
function paramsOf(callIndex: number): unknown {
	return kmQueryMock.mock.calls[callIndex][1];
}

beforeEach(() => {
	kmQueryMock.mockReset();
	endShares.mockReset();
});

describe('getUserDeviceRefs (allow MINUS block)', () => {
	it('maps rows to (serverId, deviceId) pairs', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 2,
			rows: [
				{ server_id: 'traccar', device_id: '10' },
				{ server_id: '3518cffffedf', device_id: '3' }
			]
		} as never);

		const refs = await getUserDeviceRefs(42);
		expect(refs).toEqual([
			{ serverId: 'traccar', deviceId: 10 },
			{ serverId: '3518cffffedf', deviceId: 3 }
		]);
		expect(refs.every((r) => typeof r.deviceId === 'number')).toBe(true);
	});

	it('issues a single allow-EXCEPT-block query keyed on the user id', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);

		await getUserDeviceRefs(42);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);

		const sql = sqlOf(0);
		// Both halves of the deny-overrides math must be present, joined by EXCEPT,
		// so it is allow-minus-block that runs — not a bare allow lookup.
		expect(sql).toContain("kind = 'allow'");
		expect(sql).toContain("kind = 'block'");
		expect(sql).toContain('EXCEPT');
		// allow comes before block, on either side of the EXCEPT.
		const allowAt = sql.indexOf("kind = 'allow'");
		const exceptAt = sql.indexOf('EXCEPT');
		const blockAt = sql.indexOf("kind = 'block'");
		expect(allowAt).toBeLessThan(exceptAt);
		expect(exceptAt).toBeLessThan(blockAt);

		expect(paramsOf(0)).toEqual([42]);
	});
});

// One number on two servers, and one device of the number 99.
const TWO = [
	{ serverId: 'north', deviceId: 1 },
	{ serverId: 'south', deviceId: 1 }
];
const ONE = { serverId: 'north', deviceId: 99 };

describe('setUserDevices (replace the ALLOW set, preserve blocks)', () => {
	it('first issues a DELETE scoped to kind=allow (never wipes blocks)', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		await setUserDevices(7, TWO);

		const deleteSql = sqlOf(0);
		expect(deleteSql).toContain('DELETE FROM km_device_access');
		// The scope guard: an unscoped DELETE would also remove this user's blocks,
		// silently widening their access. That regression must fail this assertion.
		expect(deleteSql).toContain("kind = 'allow'");
		expect(deleteSql).not.toContain("kind = 'block'");
		expect(paramsOf(0)).toEqual([7]);
	});

	it('then INSERTs allow rows for a non-empty list', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		await setUserDevices(7, TWO);
		expect(kmQueryMock).toHaveBeenCalledTimes(2);

		const insertSql = sqlOf(1);
		expect(insertSql).toContain('INSERT INTO km_device_access');
		expect(insertSql).toContain("'allow'");
		expect(insertSql).toContain('(d.server_id, d.device_id) IN');
		expect(paramsOf(1)).toEqual([7, ['north', 'south'], [1, 1]]);
		// after the write: share links of a device taken away end here
		expect(endShares.mock.calls).toEqual([[7]]);
	});

	it('issues only the DELETE when the list is empty', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		await setUserDevices(7, []);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		expect(sqlOf(0)).toContain('DELETE FROM km_device_access');
	});
});

describe('setUserDeviceBlock (per-user deny override)', () => {
	it('blocked=true INSERTs a block row', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		await setUserDeviceBlock(7, ONE, true);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);

		const sql = sqlOf(0);
		expect(sql).toContain('INSERT INTO km_device_access');
		expect(sql).toContain("'block'");
		expect(paramsOf(0)).toEqual([7, 'north', 99]);
		expect(endShares.mock.calls).toEqual([[7]]);
	});

	it('blocked=false DELETEs the block row, scoped to kind=block', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		await setUserDeviceBlock(7, ONE, false);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);

		const sql = sqlOf(0);
		expect(sql).toContain('DELETE FROM km_device_access');
		expect(sql).toContain("kind = 'block'");
		// Clearing a block must not touch the allow grant.
		expect(sql).not.toContain("kind = 'allow'");
		expect(paramsOf(0)).toEqual([7, 'north', 99]);
	});
});

describe('importDevicesForUser (OIDC login import)', () => {
	it('upserts km_devices on (server_id, device_id) and grants allow access', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		// serverId is the login-provenance connection, NOT a hardcoded 'traccar':
		// devices and grants land under the server the user logged in via.
		await importDevicesForUser('mirror-a', 5, [
			{ id: 1, name: 'Phone' },
			{ id: 2, name: 'Van', lastUpdate: '2026-07-01T00:00:00Z' }
		]);
		expect(kmQueryMock).toHaveBeenCalledTimes(2);

		const upsertSql = sqlOf(0);
		expect(upsertSql).toContain('INSERT INTO km_devices');
		expect(upsertSql).toContain('ON CONFLICT (server_id, device_id)');
		// A deleted device must not come back with the sync: the marker filter is in
		// the INSERT itself (not a pre-check), so a sync racing a delete cannot
		// re-create the row.
		expect(upsertSql).toContain('WHERE NOT EXISTS');
		expect(upsertSql).toContain('FROM km_deleted_devices m');
		expect(upsertSql).toContain('m.server_id = $1 AND m.device_id = ids.id');
		// disabled is the operator's coverage decision: new rows enter disabled=true
		// and the conflict path must never write it (the disabled-clobber bug).
		expect(upsertSql).toContain(
			'DO UPDATE SET name = EXCLUDED.name, unique_id = COALESCE(EXCLUDED.unique_id, km_devices.unique_id), last_fixtime = COALESCE(EXCLUDED.last_fixtime, km_devices.last_fixtime)'
		);
		expect(upsertSql).not.toContain('disabled = EXCLUDED');
		// params: server_id, then arrays unzipped: [ids], [names], [uniqueIds], [lastUpdates]
		expect(paramsOf(0)).toEqual([
			'mirror-a',
			[1, 2],
			['Phone', 'Van'],
			[null, null],
			[null, '2026-07-01T00:00:00Z']
		]);

		const grantSql = sqlOf(1);
		expect(grantSql).toContain('INSERT INTO km_device_access');
		expect(grantSql).toContain("'allow'");
		expect(paramsOf(1)).toEqual(['mirror-a', 5, [1, 2]]);
	});

	it('is a no-op for an empty device list', async () => {
		await importDevicesForUser('traccar', 5, []);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});
});

describe('listPhones (Settings > Connections)', () => {
	it('reads the OsmAnd devices in one query and maps them like every device list', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rows: [
				{ server_id: 'osmand', device_id: '1', name: 'Kala phone', disabled: false, unique_id: 'kp1', last_fixtime: new Date('2026-12-01T10:00:00Z') },
				{ server_id: 'osmand', device_id: '2', name: 'zz9', disabled: true, unique_id: 'zz9', last_fixtime: null }
			],
			rowCount: 2
		} as never);
		expect(await listPhones()).toEqual([
			{ serverId: 'osmand', id: 1, name: 'Kala phone', disabled: false, uniqueId: 'kp1', lastFixtime: '2026-12-01T10:00:00.000Z' },
			{ serverId: 'osmand', id: 2, name: 'zz9', disabled: true, uniqueId: 'zz9', lastFixtime: null }
		]);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		expect(sqlOf(0)).toContain("FROM km_devices WHERE source = 'osmand'");
	});
});
