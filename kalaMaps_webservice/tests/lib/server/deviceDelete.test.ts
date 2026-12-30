import { describe, it, expect, vi, beforeEach } from 'vitest';

// deleteDevice is ONE SHORT transaction over the fake client (the osmand.test.ts
// pattern): lock the device row, cancel its jobs, delete the bounded rows, write the
// marker with purged_at NULL, delete the registry row. The device's big tables are
// deliberately NOT in this request (the loader's reconcile_deleted purges them); the
// WIRING asserted here is that they are absent, that the marker is written with the
// purge pending, and that undo only lifts a finished purge.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn()
}));

import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import {
	deleteDevice,
	listDeletedMarkers,
	removeDeletedMarker,
	upsertDevices
} from '../../../src/lib/server/devices';
import { subscribeListChange } from '../../../src/lib/shared/pushBus';

const kmQueryMock = vi.mocked(kmQuery);
const txMock = vi.mocked(kmTransaction);

type Reply = { rows: Record<string, unknown>[]; rowCount?: number };
let calls: { sql: string; params: unknown[] | undefined }[];

/** Script the fake client: each query answered by the next reply in order. */
function script(...replies: Reply[]) {
	calls = [];
	const queue = [...replies];
	txMock.mockImplementation(async (fn) => {
		const client = {
			query: async (sql: string, params?: unknown[]) => {
				calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
				return queue.shift() ?? { rows: [], rowCount: 0 };
			}
		};
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return fn(client as any);
	});
}

const flat = (sql: string) => sql.replace(/\s+/g, ' ').trim();

beforeEach(() => {
	kmQueryMock.mockReset();
	txMock.mockReset();
});

describe('deleteDevice', () => {
	it('tells the open session sockets that the list changed', async () => {
		script({ rows: [{ name: 'Van', source: 'traccar', unique_id: null }], rowCount: 1 });
		const heard = vi.fn();
		const off = subscribeListChange(heard);
		await deleteDevice('srv', 7, { id: 1 });
		off();
		expect(heard).toHaveBeenCalledTimes(1);
	});

	it('runs the short transaction: jobs, kept days, grants, tokens, registry row, marker', async () => {
		script(
			{ rows: [{ name: 'Van', source: 'traccar', unique_id: 'IMEI1' }], rowCount: 1 }, // the device
			{ rows: [], rowCount: 2 }, // km_jobs cancelled
			{ rows: [], rowCount: 4 }, // km_kept_days
			{ rows: [], rowCount: 3 }, // km_device_access
			{ rows: [], rowCount: 1 }, // km_share_tokens
			{ rows: [], rowCount: 1 }, // km_devices
			{ rows: [], rowCount: 1 } // marker
		);
		const r = await deleteDevice('srv', 7, { id: 42 });
		expect(r).toEqual({
			name: 'Van',
			source: 'traccar',
			deleted: {
				km_jobs_cancelled: 2,
				km_device_access: 3,
				km_share_tokens: 1,
				km_devices: 1
			},
			purge: 'pending'
		});

		// Jobs: cancelled the way the app cancels them (queued -> cancelled, running ->
		// cancel_requested), matched by the device_ids containment and the server pin.
		const jobs = calls[1].sql;
		expect(jobs).toContain('UPDATE km_jobs');
		expect(jobs).toContain("status = 'queued' THEN 'cancelled' ELSE 'cancel_requested'");
		expect(jobs).toContain("params->'device_ids' @> to_jsonb($2::bigint)");
		expect(jobs).toContain("coalesce(params->>'server_id', $1) = $1");
		expect(calls[1].params).toEqual(['srv', 7]);

		// The drives kept of the device's days are drawn from its positions and go with it.
		expect(calls[2].sql).toContain('DELETE FROM km_kept_days');

		// Share tokens only for THIS server (a NULL-server legacy row is ambiguous
		// and must not be taken); access grants keyed (server, device).
		expect(calls[3].sql).toContain('DELETE FROM km_device_access');
		expect(calls[3].sql).toContain('server_id = $1 AND device_id = $2');
		expect(calls[4].sql).toContain('DELETE FROM km_share_tokens');
		expect(calls[4].sql).toContain('server_id = $1 AND device_id = $2');

		// The registry row goes, then the marker: the sync skips this pair from here
		// on, and purged_at is left NULL (the loader's purge is pending).
		expect(flat(calls[5].sql)).toContain('DELETE FROM km_devices');
		const marker = calls[6];
		expect(marker.sql).toContain('INSERT INTO km_deleted_devices');
		expect(marker.params).toEqual(['srv', 7, 'IMEI1', 42]);
		expect(marker.sql).not.toContain('purged_at'); // NULL by default: purge pending

		// ONE transaction for the whole request.
		expect(txMock).toHaveBeenCalledTimes(1);

		// A Traccar device does not touch the OsmAnd id sequence.
		expect(calls.some((c) => c.sql.includes('km_osmand_device_seq'))).toBe(false);
	});

	it('never touches the tables the workers purge', async () => {
		script(
			{ rows: [{ name: 'n', source: 'traccar', unique_id: null }], rowCount: 1 },
			{ rows: [], rowCount: 0 }, // jobs
			{ rows: [], rowCount: 0 }, // access
			{ rows: [], rowCount: 0 }, // share tokens
			{ rows: [], rowCount: 1 }, // km_devices
			{ rows: [], rowCount: 1 } // marker
		);
		await deleteDevice('srv', 7, { id: 1 });
		for (const sql of calls.map((c) => c.sql)) {
			// the loader's reconcile_deleted owns these two, the ingestor's
			// reconcile_dropped the h3 ones; the cursors go with the purge
			expect(sql).not.toContain('km_positions');
			expect(sql).not.toContain('km_pruned');
			expect(sql).not.toContain('km_loader_state');
			expect(sql).not.toContain('km_pruner_state');
			expect(sql).not.toContain('km_h3_stats');
			expect(sql).not.toContain('km_h3_prep');
			expect(sql).not.toContain('km_device_hour_cells');
			expect(sql).not.toContain('system_cursors');
		}
	});

	it('lifts the OsmAnd id sequence so the id is never handed to another phone', async () => {
		script(
			{ rows: [{ name: 'Kala phone', source: 'osmand', unique_id: 'kp1' }], rowCount: 1 },
			{ rows: [], rowCount: 0 }, // jobs
			{ rows: [], rowCount: 0 }, // access
			{ rows: [], rowCount: 0 }, // share tokens
			{ rows: [], rowCount: 1 }, // km_devices
			{ rows: [], rowCount: 1 }, // marker
			{ rows: [], rowCount: 1 } // setval
		);
		const r = await deleteDevice('osmand', 5, { id: 9 });
		expect(r?.source).toBe('osmand');
		const setval = calls.find((c) => c.sql.includes('setval'));
		expect(setval).toBeDefined();
		expect(setval?.params).toEqual([5]);
	});

	it('returns null for an unknown (or already deleted) device and writes nothing', async () => {
		script({ rows: [], rowCount: 0 });
		expect(await deleteDevice('srv', 7, { id: 42 })).toBeNull();
		expect(calls).toHaveLength(1);
	});
});

describe('deleted-device markers', () => {
	it('listDeletedMarkers maps the rows, with the deleting username and purged_at', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 2,
			rows: [
				{
					server_id: 'srv',
					device_id: '7',
					unique_id: 'IMEI1',
					deleted_at: new Date('2026-12-15T10:00:00Z'),
					deleted_by_username: 'admin',
					purged_at: new Date('2026-12-15T10:05:00Z')
				},
				{
					server_id: 'srv',
					device_id: '8',
					unique_id: null,
					deleted_at: new Date('2026-12-15T11:00:00Z'),
					deleted_by_username: null,
					purged_at: null // still purging
				}
			]
		} as never);
		expect(await listDeletedMarkers()).toEqual([
			{
				serverId: 'srv',
				deviceId: 7,
				uniqueId: 'IMEI1',
				deletedAt: '2026-12-15T10:00:00.000Z',
				deletedBy: 'admin',
				purgedAt: '2026-12-15T10:05:00.000Z'
			},
			{
				serverId: 'srv',
				deviceId: 8,
				uniqueId: null,
				deletedAt: '2026-12-15T11:00:00.000Z',
				deletedBy: null,
				purgedAt: null
			}
		]);
		expect(flat(kmQueryMock.mock.calls[0][0] as string)).toContain('FROM km_deleted_devices');
		expect(flat(kmQueryMock.mock.calls[0][0] as string)).toContain('m.purged_at');
	});

	it('lifts a finished marker; refuses while the purge is running; absent when no marker', async () => {
		// purged_at stamped: the DELETE matches
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never);
		expect(await removeDeletedMarker('srv', 7)).toBe('lifted');
		expect(flat(kmQueryMock.mock.calls[0][0] as string)).toContain(
			'DELETE FROM km_deleted_devices WHERE server_id = $1 AND device_id = $2 AND purged_at IS NOT NULL'
		);

		// purge still running: the DELETE matches nothing, the existence check does
		kmQueryMock.mockReset();
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{}] } as never);
		expect(await removeDeletedMarker('srv', 7)).toBe('purging');
		expect(flat(kmQueryMock.mock.calls[1][0] as string)).toContain('SELECT 1 FROM km_deleted_devices');

		// no marker at all
		kmQueryMock.mockReset();
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		expect(await removeDeletedMarker('srv', 8)).toBe('absent');
	});
});

describe('upsertDevices skips a marked device', () => {
	it('filters the marker inside the INSERT, and keeps the upsert params', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		await upsertDevices('srv', [{ id: 7, name: 'Van' }]);
		const sql = flat(kmQueryMock.mock.calls[0][0] as string);
		expect(sql).toContain('INSERT INTO km_devices');
		// The filter is part of the insert statement itself, not a lookup before it.
		expect(sql).toContain('WHERE NOT EXISTS');
		expect(sql).toContain('FROM km_deleted_devices m');
		expect(sql).toContain('m.server_id = $1 AND m.device_id = ids.id');
		// The rows come from the unnest, so one marked id is dropped and the rest upsert.
		expect(sql).toContain('unnest($2::bigint[], $3::text[], $4::timestamptz[], $5::text[]');
		expect(kmQueryMock.mock.calls[0][1]).toEqual(['srv', [7], [null], [null], ['Van'], [null], [null], [null], [null]]);
	});
});