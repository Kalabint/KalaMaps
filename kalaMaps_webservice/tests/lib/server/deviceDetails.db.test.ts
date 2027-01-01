/**
 * The details against a real database: KM_TEST_THROWAWAY_DB=1 with POSTGRES_HOST, _PORT,
 * _USER, _PASSWORD of a throwaway server and a KM_DB starting with kmi_ (created when
 * missing, left to the caller to drop).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { listDevices, upsertDevices } from '$lib/server/devices';
import { editDeviceDetails } from '$lib/server/deviceDetails';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

run('details kept here and filled in by the sync', () => {
	const sync = (name: string, model: string) => upsertDevices('north', [{ id: 1, name, model }]);
	const held = async (id = 1) => (await listDevices()).find((d) => d.id === id)!;

	beforeAll(async () => {
		await kmQuery('SELECT 1');
	}, 60_000);

	beforeEach(async () => {
		await kmQuery('TRUNCATE km_devices CASCADE');
		await sync('Rover', 'A');
	});

	it('follows the sync until a field is changed here, and again once given back', async () => {
		expect(await held()).toMatchObject({ name: 'Rover', model: 'A' });
		await editDeviceDetails('north', 1, { values: { name: 'Cart', model: 'A' }, reset: [] });
		// the model was sent unchanged: it stays the sync's
		expect((await held()).edited).toEqual(['name']);
		await sync('Rover two', 'B');
		expect(await held()).toMatchObject({ name: 'Cart', model: 'B' });
		await editDeviceDetails('north', 1, { values: {}, reset: ['name'] });
		await sync('Rover two', 'B');
		expect((await held()).name).toBe('Rover two');
		expect((await held()).edited).toBeUndefined();
	});

	it('leaves the fields of a phone alone and records nothing for it', async () => {
		await kmQuery(
			`INSERT INTO km_devices (server_id, device_id, name, source) VALUES ('north', 2, 'Phone', 'osmand')`
		);
		await editDeviceDetails('north', 2, { values: { name: 'Mine', note: 'n' }, reset: [] });
		await upsertDevices('north', [{ id: 2, name: 'Stranger' }]);
		expect(await held(2)).toMatchObject({ name: 'Mine', note: 'n' });
		expect((await held(2)).edited).toBeUndefined();
	});

	const stored = async (id = 1) =>
		(
			await kmQuery<{ attributes: Record<string, unknown> }>(
				'SELECT attributes FROM km_devices WHERE device_id = $1',
				[id]
			)
		).rows[0].attributes;

	it('empties what Traccar has emptied, and keeps keys nobody listed', async () => {
		await upsertDevices('north', [{ id: 1, name: 'Rover', model: 'A', contact: 'c' }]);
		await kmQuery(`UPDATE km_devices SET attributes = attributes || '{"other": 1}'`);
		await editDeviceDetails('north', 1, { values: { contact: 'mine', note: 'n' }, reset: [] });
		await upsertDevices('north', [{ id: 1, name: 'Rover' }]);
		expect(await stored()).toEqual({
			contact: 'mine',
			note: 'n',
			other: 1,
			edited: ['contact', 'note']
		});
		await editDeviceDetails('north', 1, { values: {}, reset: ['contact', 'note'] });
		expect(await stored()).toEqual({ contact: 'mine', note: 'n', other: 1 });
	});
});
