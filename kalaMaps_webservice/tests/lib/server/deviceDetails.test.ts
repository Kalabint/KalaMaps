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
import { upsertDevices } from '$lib/server/devices';
import { DEVICE_FIELDS } from '$lib/shared/deviceFields';
import { MIGRATIONS } from '$lib/server/storage/migrations';
import { PATCH } from '../../../src/routes/(protected)/api/devices/[id]/details/+server';

const kmQueryMock = vi.mocked(kmQuery);
const flat = (sql: string) => sql.replace(/\s+/g, ' ');
const stored = (over: Record<string, unknown> = {}) => ({
	source: 'traccar',
	edited: [],
	name: 'Rover',
	category: null,
	model: null,
	phone: null,
	contact: null,
	note: null,
	...over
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

describe('the list of fields', () => {
	it('has a column each, in the schema of new installations and in the migration', async () => {
		const { readFileSync } = await import('node:fs');
		const schema = readFileSync('src/lib/server/storage/kalamapsDb.ts', 'utf8');
		const table = schema.split('CREATE TABLE IF NOT EXISTS km_devices (')[1].split('PRIMARY KEY')[0];
		const step = MIGRATIONS.find((m) => m.id === 'device-details')!.sql;
		for (const { key } of DEVICE_FIELDS) {
			expect(table, key).toMatch(new RegExp(`^\\t${key} text`, 'm'));
			if (key !== 'name') expect(step, key).toContain(`'${key}', 'text'`);
		}
		expect(table).toContain('edited text[]');
		expect(step).toContain("'edited', 'text[]");
	});
});

describe('the sync', () => {
	it('writes every synced field unless it was changed here or the device is not synced', async () => {
		await upsertDevices('s', [{ id: 7, name: 'Van', model: 'x'.repeat(200), phone: '  ' }]);
		const [sql, params] = kmQueryMock.mock.calls[0] as unknown as [string, unknown[]];
		for (const { key, sync } of DEVICE_FIELDS) {
			const rule = `${key} = CASE WHEN km_devices.source = 'traccar' AND '${key}' <> ALL(km_devices.edited) THEN EXCLUDED.${key}`;
			if (sync) expect(flat(sql)).toContain(rule);
			else expect(flat(sql)).not.toContain(`EXCLUDED.${key}`);
		}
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

	it('writes what was sent, records it as changed here, and empties with ""', async () => {
		await patch({ serverId: 's', name: ' Bus ', contact: '' });
		const [sql, params] = updates()[0];
		expect(flat(sql)).toContain('SET name = $3, contact = $4, edited =');
		expect(flat(sql)).toContain("CASE WHEN name IS DISTINCT FROM $3 THEN 'name' END");
		expect(params).toEqual(['s', 7, 'Bus', null]);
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
		await patch({ serverId: 's', reset: ['name'] });
		expect(updates()[0][1]).toEqual(['s', 7, ['name']]);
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
