/**
 * Rights by (server, number) against a real database (KM_TEST_THROWAWAY_DB=1 with
 * POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, holding loader/schema.sql,
 * pruner/schema.sql and the ingestor's system_cursors, left to the caller to drop).
 */
import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { getUserDeviceRefs, setUserDeviceBlock, setUserDevices } from '$lib/server/devices';
import { listUsers } from '$lib/server/users';
import { createShareToken } from '$lib/server/security/shareToken';
import { keyAuth } from '$lib/server/security/apiKeyAuth';
import { GET } from '../../../src/routes/(protected)/api/status/[kind]/+server';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

const NORTH = { serverId: 'north', deviceId: 1 };
const SOUTH = { serverId: 'south', deviceId: 1 };

run('rights to one number on two servers', () => {
	let user = 0;

	const access = async () =>
		(
			await kmQuery<{ r: string }>(
				`SELECT server_id || ':' || device_id || ' ' || kind AS r FROM km_device_access
				 WHERE user_id = $1 ORDER BY 1`,
				[user]
			)
		).rows.map((x) => x.r);

	const alive = async () =>
		(
			await kmQuery<{ server_id: string }>(
				'SELECT server_id FROM km_share_tokens WHERE revoked_at IS NULL ORDER BY 1'
			)
		).rows.map((x) => x.server_id);

	const share = (ref: typeof NORTH) =>
		createShareToken({ ...ref, viewFrom: new Date(), viewTo: null, createdBy: user });

	const progressEvent = () => ({
		params: { kind: 'progress' },
		locals: { user: { id: user, isAdmin: false } } as App.Locals
	});

	const servers = async (res: Response) =>
		((await res.json()) as { devices: { serverId: string; name: string }[] }).devices.map(
			(d) => `${d.serverId} ${d.name}`
		);

	beforeAll(async () => {
		await kmQuery('SELECT 1');
	}, 60_000);

	beforeEach(async () => {
		await kmQuery('TRUNCATE km_share_tokens, km_devices, km_users CASCADE');
		await kmQuery(
			`INSERT INTO km_devices (server_id, device_id, name) VALUES
			 ('north', 1, 'Rover'), ('south', 1, 'Rover'), ('south', 2, 'Cart')`
		);
		user = Number(
			(await kmQuery<{ id: string }>(`INSERT INTO km_users (username) VALUES ('a') RETURNING id`))
				.rows[0].id
		);
	});

	it('grants the named pair only, and lists it under its key', async () => {
		await setUserDevices(user, [NORTH]);
		expect(await access()).toEqual(['north:1 allow']);
		expect((await listUsers())[0].deviceKeys).toEqual(['north:1']);
		await setUserDevices(user, [SOUTH, { serverId: 'north', deviceId: 2 }]);
		// no device 2 on north
		expect(await access()).toEqual(['south:1 allow']);
	});

	it('lists a block in no selection', async () => {
		await setUserDevices(user, [NORTH]);
		await setUserDeviceBlock(user, NORTH, true);
		await setUserDeviceBlock(user, SOUTH, true);
		expect((await listUsers())[0].deviceKeys).toEqual(['north:1']);
	});

	it('blocks and unblocks one of the two', async () => {
		await setUserDevices(user, [NORTH, SOUTH]);
		await setUserDeviceBlock(user, NORTH, true);
		expect(await access()).toEqual(['north:1 allow', 'north:1 block', 'south:1 allow']);
		expect(await getUserDeviceRefs(user)).toEqual([SOUTH]);
		await setUserDeviceBlock(user, SOUTH, true);
		await setUserDeviceBlock(user, NORTH, false);
		expect(await access()).toEqual(['north:1 allow', 'south:1 allow', 'south:1 block']);
		expect(await getUserDeviceRefs(user)).toEqual([NORTH]);
	});

	it('ends the links of the pair taken away, not of its namesake', async () => {
		await setUserDevices(user, [NORTH, SOUTH]);
		await share(NORTH);
		await share(SOUTH);
		await setUserDevices(user, [NORTH]);
		expect(await alive()).toEqual(['north']);
		await setUserDeviceBlock(user, SOUTH, true);
		expect(await alive()).toEqual(['north']);
		await setUserDeviceBlock(user, NORTH, true);
		expect(await alive()).toEqual([]);
	});

	it('shows a user the progress of the granted pair only', async () => {
		await setUserDevices(user, [NORTH]);
		const res = await GET(progressEvent() as unknown as RequestEvent);
		expect(await servers(res)).toEqual(['north Rover']);
		await setUserDevices(user, []);
		expect(await servers(await GET(progressEvent() as unknown as RequestEvent))).toEqual([]);
	});

	it('shows an access key what its owner may see', async () => {
		await setUserDevices(user, [SOUTH]);
		const key = `kmk_${randomBytes(32).toString('base64url')}`;
		await kmQuery(
			`INSERT INTO km_api_keys (user_id, name, token_hash, hint) VALUES ($1, 'k', $2, $3)`,
			[user, createHash('sha256').update(key).digest('hex'), key.slice(-4)]
		);
		const event = {
			url: new URL('http://localhost/api/status/progress'),
			route: { id: '/(protected)/api/status/[kind]' },
			params: { kind: 'progress' },
			request: new Request('http://localhost/api/status/progress'),
			locals: {} as App.Locals,
			isSubRequest: false,
			getClientAddress: () => '127.0.0.1'
		} as unknown as RequestEvent;
		const res = await keyAuth(event, (e) => GET(e), key);
		expect(res.status).toBe(200);
		expect(await servers(res)).toEqual(['south Rover']);
	});
});
