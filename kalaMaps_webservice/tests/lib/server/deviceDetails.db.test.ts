/**
 * The details against a real database: KM_TEST_THROWAWAY_DB=1 with POSTGRES_HOST, _PORT,
 * _USER, _PASSWORD of a throwaway server and a KM_DB starting with kmi_ (created when
 * missing, left to the caller to drop).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { MIGRATIONS } from '$lib/server/storage/migrations';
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

// The step on a table of its own: a temporary km_devices stands before the real one.
run('the step device-attributes', () => {
	const step = MIGRATIONS.find((m) => m.id === 'device-attributes')!.sql;
	const SIX = `category text, model text, phone text, contact text, note text,
		edited text[] NOT NULL DEFAULT '{}'`;

	/** The table of `columns` with `rows`, the step run twice, then all of it as it is. */
	const after = (columns: string, rows: string) =>
		kmTransaction(async (db) => {
			await db.query(
				`CREATE TEMP TABLE km_devices (device_id int, name text, ${columns}) ON COMMIT DROP`
			);
			await db.query(`INSERT INTO km_devices ${rows}`);
			await db.query(step);
			await db.query(step);
			return (await db.query('SELECT * FROM km_devices ORDER BY device_id')).rows;
		});

	it('adds the column to a table without details', async () => {
		expect(await after('source text', `(device_id, name) VALUES (1, 'Rover')`)).toEqual([
			{ device_id: 1, name: 'Rover', source: null, attributes: {} }
		]);
	});

	it('moves every value of the six columns, without nulls and empty text, and drops them', async () => {
		expect(
			await after(
				SIX,
				`VALUES (1, 'Rover', 'car', 'A', '+1', 'c', 'two\nlines', '{note,name}'),
				        (2, 'Cart', NULL, '', NULL, NULL, NULL, '{}')`
			)
		).toEqual([
			{
				device_id: 1,
				name: 'Rover',
				attributes: {
					category: 'car',
					model: 'A',
					phone: '+1',
					contact: 'c',
					note: 'two\nlines',
					edited: ['note', 'name']
				}
			},
			{ device_id: 2, name: 'Cart', attributes: {} }
		]);
	});

	it('takes up where only some of the six are left', async () => {
		expect(
			await after(
				`note text, attributes jsonb NOT NULL DEFAULT '{}'`,
				`VALUES (1, 'Rover', 'n', '{"model": "A"}')`
			)
		).toEqual([{ device_id: 1, name: 'Rover', attributes: { model: 'A', note: 'n' } }]);
	});

	it('leaves a table of the new shape as it is', async () => {
		expect(
			await after(
				`attributes jsonb NOT NULL DEFAULT '{}'`,
				`VALUES (1, 'Rover', '{"model": "A", "edited": ["model"]}')`
			)
		).toEqual([{ device_id: 1, name: 'Rover', attributes: { model: 'A', edited: ['model'] } }]);
	});
});
