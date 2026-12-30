import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const query = vi.fn();
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: (fn: (db: { query: typeof query }) => unknown) => fn({ query })
}));
vi.mock('$lib/server/security/shareToken', () => ({ endSharesWithoutRight: vi.fn() }));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { listDevices, upsertDevices } from '$lib/server/devices';
import { DEVICE_FIELDS } from '$lib/shared/deviceFields';
import { MIGRATIONS } from '$lib/server/storage/migrations';
import { PATCH } from '../../../src/routes/(protected)/api/devices/[id]/details/+server';

const kmQueryMock = vi.mocked(kmQuery);
const flat = (sql: string) => sql.replace(/\s+/g, ' ');
const stored = (attributes: Record<string, unknown> = {}, source = 'traccar') => ({
	source,
	name: 'Rover',
	attributes
});

function patch(body: unknown, isAdmin = true) {
	return PATCH({
		params: { id: '7' },
		locals: { user: { id: 1, username: 'a', isAdmin } },
		request: new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) })
	} as unknown as RequestEvent);
}
const updates = () => query.mock.calls.filter((c) => c[0].trim().startsWith('UPDATE'));

beforeEach(() => {
	query.mockReset().mockResolvedValue({ rows: [stored()] });
	kmQueryMock.mockReset().mockResolvedValue({ rows: [], rowCount: 0 } as never);
});
afterEach(() => vi.unstubAllGlobals());

describe('the storage', () => {
	it('is one column, in the schema of new installations and in the step', async () => {
		const { readFileSync } = await import('node:fs');
		const schema = readFileSync('src/lib/server/storage/kalamapsDb.ts', 'utf8');
		const table = schema.split('CREATE TABLE IF NOT EXISTS km_devices (')[1].split('PRIMARY KEY')[0];
		expect(table).toMatch(/^\tattributes jsonb NOT NULL DEFAULT '\{\}'/m);
		for (const { key } of DEVICE_FIELDS)
			if (key !== 'name') expect(table, key).not.toMatch(new RegExp(`^\\t${key} `, 'm'));
		const step = MIGRATIONS.find((m) => m.id === 'device-attributes')!.sql;
		expect(step).toContain('ADD COLUMN attributes jsonb');
		expect(step).toContain('DROP COLUMN');
	});

	it('never leaves as a whole: the lists read the listed keys, one by one', async () => {
		await listDevices();
		const sql = kmQueryMock.mock.calls[0][0] as string;
		for (const { key } of DEVICE_FIELDS)
			if (key !== 'name') expect(sql).toContain(`attributes->>'${key}' AS ${key}`);
		expect(sql).not.toMatch(/attributes(,|\s+FROM)/);
	});
});

describe('the sync', () => {
	it('replaces the synced keys nobody changed here, and no others', async () => {
		await upsertDevices('s', [{ id: 7, name: 'Van', model: 'x'.repeat(200), phone: '  ' }]);
		const [sql, params] = kmQueryMock.mock.calls[0] as unknown as [string, unknown[]];
		const text = flat(sql);
		const synced = DEVICE_FIELDS.filter((f) => f.sync && f.key !== 'name').map((f) => f.key);
		expect(text).toContain(`unnest('{${synced.join()}}'::text[])`);
		expect(text).toContain("NOT coalesce(km_devices.attributes->'edited' ? 'name', false)");
		expect(text).toContain("attributes = CASE WHEN km_devices.source = 'traccar' THEN (km_devices.attributes - ");
		expect(text).toContain('ELSE km_devices.attributes END');
		// never the plain merge, which would keep what Traccar has emptied
		expect(text).not.toContain('km_devices.attributes || EXCLUDED');
		// name, phone, model, contact, category: cut to length, none when blank
		expect(params.slice(4)).toEqual([['Van'], [null], ['x'.repeat(100)], [null], [null]]);
	});
});

describe('PATCH /api/devices/[id]/details', () => {
	it('is an admin’s alone', async () => {
		await expect(patch({ serverId: 's', name: 'x' }, false)).rejects.toMatchObject({ status: 403 });
		expect(query).not.toHaveBeenCalled();
	});

	it.each([
		[{ name: 'x' }],
		[{ serverId: 's' }],
		[{ serverId: 's', name: '  ' }],
		[{ serverId: 's', model: 'x'.repeat(101) }],
		[{ serverId: 's', note: 5 }],
		[{ serverId: 's', reset: ['note'] }],
		[{ serverId: 's', reset: 'name' }]
	])('refuses %j', async (body) => {
		await expect(patch(body)).rejects.toMatchObject({ status: 400 });
		expect(updates()).toEqual([]);
	});

	it('writes what differs, records it as changed here, empties with "" and keeps the rest', async () => {
		query.mockResolvedValue({ rows: [stored({ contact: 'c', model: 'M', other: 1 })] });
		await patch({ serverId: 's', name: ' Bus ', contact: '', model: 'M' });
		expect(updates()[0][1]).toEqual([
			's',
			7,
			'Bus',
			{ model: 'M', other: 1, edited: ['contact', 'name'] }
		]);
	});

	it('records nothing for a device without a sync', async () => {
		query.mockResolvedValue({ rows: [stored({}, 'osmand')] });
		await patch({ serverId: 's', note: 'n' });
		expect(updates()[0][1]).toEqual(['s', 7, 'Rover', { note: 'n' }]);
	});

	it('404 for a device there is not', async () => {
		query.mockResolvedValue({ rows: [] });
		await expect(patch({ serverId: 's', name: 'x' })).rejects.toMatchObject({ status: 404 });
	});

	it('gives a field back and reads the device from its connection at once', async () => {
		kmQueryMock.mockImplementation((async (sql: string) =>
			sql.includes('km_connections')
				? { rows: [{ api_url: 'http://t/api', service_token: 'k' }] }
				: { rows: [] }) as never);
		const fetched = vi.fn(async (_url: string) =>
			Response.json([
				{ id: 7, name: 'From Traccar' },
				{ id: 8, name: 'Other' }
			])
		);
		vi.stubGlobal('fetch', fetched);
		query.mockImplementation(async () => ({ rows: [stored({ edited: ['name'], model: 'M' })] }));
		await patch({ serverId: 's', reset: ['name'] });
		// an `edited` that names nothing has no key
		expect(updates()[0][1]).toEqual(['s', 7, 'Rover', { model: 'M' }]);
		expect(fetched.mock.calls[0][0]).toBe('http://t/api/devices?id=7');
		const upsert = kmQueryMock.mock.calls.find((c) => c[0].includes('INSERT INTO km_devices'))!;
		expect((upsert[1] as unknown[])[1]).toEqual([7]);
	});

	it('gives it back without an answer too: the next sync fills it', async () => {
		kmQueryMock.mockResolvedValue({ rows: [{ api_url: 'http://t/api', service_token: 'k' }] } as never);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('down');
			})
		);
		expect((await patch({ serverId: 's', reset: ['model'] })).status).toBe(200);
	});
});
