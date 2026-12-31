/**
 * The user sync against a real database: KM_TEST_THROWAWAY_DB=1 with POSTGRES_HOST, _PORT,
 * _USER, _PASSWORD of a throwaway server and a KM_DB starting with kmi_ (created when
 * missing, left to the caller to drop). Traccar is a stubbed fetch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { getUserDeviceRefs, setUserDevices } from '$lib/server/devices';
import { deleteUser, syncServerUsers } from '$lib/server/users';
import { setUserPrefs } from '$lib/server/userPrefs';
import { upsertConnection } from '$lib/server/connections';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

const API = 'http://traccar.example.test/api';
const OWN = 'http://traccar.example.test/api/oidc';
const ISSUER = 'https://login.example.test';
const VIEW = { latitude: 10, longitude: 20, zoom: 9 };

run('users from Traccar', () => {
	let admin = 0;
	let asked: string[] = [];

	/** One Traccar: the token's account 1, `users`, and each user's devices by number. */
	function traccar(users: object[], devices: Record<number, number[]> = {}) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL) => {
				const url = String(input);
				asked.push(url);
				const id = /userId=(\d+)$/.exec(url)?.[1];
				// as Traccar answers: a user only for the token in the address
				if (url.endsWith('/session')) return new Response('', { status: 404 });
				const body = url.includes('/session?token=')
					? { id: 1 }
					: url.endsWith('/users')
						? users
						: (devices[Number(id)] ?? []).map((d) => ({ id: d, name: `Device ${d}` }));
				return new Response(JSON.stringify(body), { status: 200 });
			})
		);
	}

	const person = { id: 7, name: 'Person', email: 'p@example.test', ...VIEW };
	const round = () => syncServerUsers('north', API, 'tok', ISSUER, true, { addOnly: true });
	const button = () => syncServerUsers('north', API, 'tok', ISSUER, true);

	const account = async (sub = '7') =>
		(
			await kmQuery<{ id: string; prefs: { mapDefault?: unknown } }>(
				'SELECT id, prefs FROM km_users WHERE oidc_issuer = $1 AND oidc_sub = $2',
				[ISSUER, sub]
			)
		).rows[0];

	const granted = async () =>
		(await getUserDeviceRefs(Number((await account()).id))).map((d) => d.deviceId).sort();

	const keys = async (table: 'km_users' | 'km_deleted_users') =>
		(
			await kmQuery<{ k: string }>(
				`SELECT oidc_issuer || ' ' || oidc_sub AS k FROM ${table}
				  WHERE oidc_sub IS NOT NULL ORDER BY oidc_sub, oidc_issuer COLLATE "C"`
			)
		).rows.map((r) => r.k);

	beforeAll(async () => {
		await kmQuery('SELECT 1');
	}, 60_000);

	beforeEach(async () => {
		await kmQuery(
			'TRUNCATE km_deleted_users, km_deleted_devices, km_devices, km_connections, km_users CASCADE'
		);
		admin = Number(
			(
				await kmQuery<{ id: string }>(
					`INSERT INTO km_users (username, is_admin) VALUES ('root', true) RETURNING id`
				)
			).rows[0].id
		);
		asked = [];
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('has the table of deleted accounts on a fresh database, keyed by issuer and sub', async () => {
		const r = await kmQuery<{ def: string }>(
			`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
			  WHERE conrelid = 'km_deleted_users'::regclass AND contype = 'p'`
		);
		expect(r.rows[0].def).toBe('PRIMARY KEY (oidc_issuer, oidc_sub)');
	});

	it('adds a person with devices and start view, and later undoes nothing set here', async () => {
		traccar([person], { 7: [30, 31] });
		expect(await round()).toMatchObject({ created: 1, grantErrors: 0 });
		expect(await granted()).toEqual([30, 31]);
		expect((await account()).prefs.mapDefault).toEqual(VIEW);

		const id = Number((await account()).id);
		const own = { latitude: -10, longitude: -20, zoom: 5 };
		await setUserDevices(id, [{ serverId: 'north', deviceId: 30 }]);
		await setUserPrefs(id, { mapDefault: own });
		expect(await round()).toMatchObject({ created: 0 });
		expect(await granted()).toEqual([30]);
		expect((await account()).prefs.mapDefault).toEqual(own);
	});

	it('keeps a deleted person away until a Sync, which lifts the mark', async () => {
		traccar([person], { 7: [30] });
		await round();
		await deleteUser(Number((await account()).id), admin);
		expect(await keys('km_deleted_users')).toEqual([`${ISSUER} 7`]);

		asked = [];
		expect(await round()).toMatchObject({ created: 0 });
		expect(await account()).toBeUndefined();
		expect(asked.filter((u) => u.includes('userId'))).toEqual([]);

		expect(await button()).toMatchObject({ created: 1 });
		expect(await granted()).toEqual([30]);
		expect(await keys('km_deleted_users')).toEqual([]);
	});

	it('grants the devices that exist when one of the list was deleted here', async () => {
		await kmQuery(`INSERT INTO km_deleted_devices (server_id, device_id) VALUES ('north', 31)`);
		traccar([person], { 7: [30, 31] });
		expect(await round()).toMatchObject({ created: 1, grantErrors: 0 });
		expect(await granted()).toEqual([30]);
	});

	const connect = (apiUrl: string, oidcIssuer: string | null) =>
		upsertConnection({ serverId: 'north', apiUrl, oidcIssuer });

	const seed = async () => {
		await connect(API, null);
		await kmQuery(
			`INSERT INTO km_users (username, oidc_issuer, oidc_sub) VALUES
			 ('a', $1, '1'), ('b', $1, '2'), ('c', $2, '2')`,
			[OWN, ISSUER]
		);
		await kmQuery(
			`INSERT INTO km_deleted_users (oidc_issuer, oidc_sub) VALUES
			 ($1, '3'), ($1, '4'), ($2, '4')`,
			[OWN, ISSUER]
		);
	};

	it('moves accounts and marks to the first issuer, except where the target exists', async () => {
		await seed();
		await connect(API, ISSUER);
		expect(await keys('km_users')).toEqual([`${ISSUER} 1`, `${OWN} 2`, `${ISSUER} 2`]);
		expect(await keys('km_deleted_users')).toEqual([`${ISSUER} 3`, `${OWN} 4`, `${ISSUER} 4`]);
	});

	it('moves nothing when the address changes with the issuer', async () => {
		await seed();
		const before = [await keys('km_users'), await keys('km_deleted_users')];
		await connect('http://other.example.test/api', ISSUER);
		expect([await keys('km_users'), await keys('km_deleted_users')]).toEqual(before);
	});
});
