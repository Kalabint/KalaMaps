import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
	listUsers: vi.fn(),
	createUser: vi.fn(async () => 9),
	updateUser: vi.fn(),
	deleteUser: vi.fn(),
	listDevices: vi.fn(async () => []),
	setUserDevices: vi.fn(),
	serverNames: vi.fn(async () => ({})),
	listConnections: vi.fn(async () => [
		{ serverId: 'a', apiUrl: 'http://a.invalid/api', oidcIssuer: null as string | null },
		{ serverId: 'b', apiUrl: 'http://b.invalid/api', oidcIssuer: 'https://idp.invalid' }
	]),
	resolveOidcConfig: vi.fn(async () => ({ enabled: true, issuer: 'http://a.invalid/api/oidc' }))
}));
vi.mock('$lib/server/users', () => m);
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: async () => undefined }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: async () => ({ rows: [{ n: 0 }] })
}));
vi.mock('../../../src/routes/(protected)/layout-helpers', () => ({
	fetchAuthorizedDevices: async () => []
}));
vi.mock('$lib/server/devices', () => m);
vi.mock('$lib/server/connections', async (original) => ({
	...(await original<object>()),
	listConnections: m.listConnections,
	resolveOidcConfig: m.resolveOidcConfig
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/security/password', () => ({
	hashPassword: async (p: string) => `hash:${p}`
}));

import { load as appData } from '../../../src/routes/(protected)/+layout.server';
import { load as settingsData } from '../../../src/routes/(protected)/settings/+layout.server';
import { actions, load } from '../../../src/routes/(protected)/settings/users/[id]/+page.server';

const admin = { id: 1, isAdmin: true };
const stored = (over: Record<string, unknown> = {}) => ({
	id: 2,
	username: 'kim',
	name: 'Kim',
	email: 'kim@example.invalid',
	isAdmin: false,
	disabled: false,
	readonly: false,
	expiresAt: '2030-05-06T12:00:00.000Z',
	hasPassword: true,
	oidcIssuer: null,
	oidcSub: null,
	deviceKeys: ['a:1'],
	...over
});
/** The account as the page posts it, unchanged. */
const account = {
	name: 'Kim',
	email: 'kim@example.invalid',
	active: 'on',
	passwordChange: 'on',
	expiresAt: '2030-05-06'
};

type Fields = Record<string, string | string[]>;
type Answer = { status: number; data: { error: string; createdId?: number } };
const post = (action: 'save' | 'delete', id: string, fields: Fields = {}, user = admin) => {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields))
		for (const v of [value].flat()) body.append(key, v);
	return actions[action]({
		params: { id },
		locals: { user },
		request: new Request('http://km.test/', { method: 'POST', body })
	} as never) as Promise<Answer>;
};
const written = () =>
	[m.createUser, m.updateUser, m.setUserDevices, m.deleteUser].map((f) => f.mock.calls.length);

beforeEach(() => {
	vi.clearAllMocks();
	m.listUsers.mockResolvedValue([stored({ id: 1, username: 'boss', isAdmin: true }), stored()]);
});

describe('saving a user', () => {
	it('writes the account alone and leaves the devices', async () => {
		expect(await post('save', '2', { ...account, name: 'Kimi' })).toEqual({ saved: 2 });
		expect(m.updateUser).toHaveBeenCalledWith(2, expect.objectContaining({ name: 'Kimi' }));
		// the day is unchanged: its stored time stays
		expect(m.updateUser.mock.calls[0][1].expiresAt).toEqual(new Date(stored().expiresAt));
		expect(m.setUserDevices).not.toHaveBeenCalled();
	});

	it('ignores device ids that come without their marker', async () => {
		await post('save', '2', { ...account, deviceIds: [] });
		await post('save', '2', { ...account, deviceIds: ['a:2'] });
		expect(written()).toEqual([0, 0, 0, 0]);
	});

	it('writes the devices alone, the account untouched', async () => {
		await post('save', '2', { ...account, devices: 'on', deviceIds: ['a:2', 'b:2'] });
		await post('save', '2', { devices: 'on', deviceIds: ['a:3'] });
		expect(m.updateUser).not.toHaveBeenCalled();
		expect(m.setUserDevices.mock.calls).toEqual([
			[
				2,
				[
					{ serverId: 'a', deviceId: 2 },
					{ serverId: 'b', deviceId: 2 }
				]
			],
			[2, [{ serverId: 'a', deviceId: 3 }]]
		]);
	});

	it('takes every device away when none is chosen', async () => {
		await post('save', '2', { ...account, devices: 'on' });
		expect(m.setUserDevices).toHaveBeenCalledWith(2, []);
	});

	it('writes nothing when one device value names none', async () => {
		const r = await post('save', '2', { ...account, name: 'X', devices: 'on', deviceIds: ['7'] });
		expect(r).toMatchObject({ status: 400, data: { error: expect.stringMatching(/^Devices:/) } });
		expect(written()).toEqual([0, 0, 0, 0]);
	});

	it('says which part is not stored when the devices fail after the account', async () => {
		m.setUserDevices.mockRejectedValueOnce(new Error('down'));
		const r = await post('save', '2', { ...account, name: 'X', devices: 'on' });
		expect(r).toMatchObject({ status: 500 });
		expect(r.data.error).toContain('The account is saved');
	});

	it.each<Fields>([{ active: 'on' }, { isAdmin: 'on' }])(
		'refuses to demote or disable the own account (%o)',
		async (ticks) => {
			const r = await post('save', '1', { name: 'Boss', ...ticks });
			expect(r).toMatchObject({ status: 400, data: { error: expect.stringMatching(/^Access:/) } });
			expect(written()).toEqual([0, 0, 0, 0]);
		}
	);

	it('answers 404 to an id nobody has, 403 to who is no administrator', async () => {
		await expect(post('save', '77', account)).rejects.toMatchObject({ status: 404 });
		await expect(post('delete', '77')).rejects.toMatchObject({ status: 404 });
		await expect(post('save', '2', account, { id: 2, isAdmin: false })).rejects.toMatchObject({
			status: 403
		});
		expect(written()).toEqual([0, 0, 0, 0]);
	});
});

describe('creating a user', () => {
	const fresh = { name: '', username: 'robin', password: 'long enough' };

	it('makes the account in one write when it has the usual rights', async () => {
		expect(await post('save', 'new', { ...fresh, active: 'on', passwordChange: 'on' })).toEqual({
			saved: 9
		});
		expect(m.createUser).toHaveBeenCalledWith({
			username: 'robin',
			name: 'robin',
			email: '',
			passwordHash: 'hash:long enough',
			isAdmin: false
		});
		expect(written()).toEqual([1, 0, 0, 0]);
	});

	it('stores the other ticks and the devices with it', async () => {
		await post('save', 'new', { ...fresh, devices: 'on', deviceIds: ['a:1'] });
		expect(m.updateUser).toHaveBeenCalledWith(
			9,
			expect.objectContaining({ disabled: true, readonly: true, passwordHash: undefined })
		);
		expect(m.setUserDevices).toHaveBeenCalledWith(9, [{ serverId: 'a', deviceId: 1 }]);
	});

	it('refuses a short password and a taken name', async () => {
		expect(await post('save', 'new', { ...fresh, password: 'short' })).toMatchObject({
			status: 400
		});
		m.createUser.mockRejectedValueOnce(new Error('violates "km_users_username_key"'));
		const r = await post('save', 'new', { ...fresh, devices: 'on' });
		expect(r.data.error).toContain('already taken');
		expect(m.setUserDevices).not.toHaveBeenCalled();
	});

	it('hands on the new id when the rest fails', async () => {
		m.setUserDevices.mockRejectedValueOnce(new Error('down'));
		const r = await post('save', 'new', { ...fresh, devices: 'on' });
		expect(r.data.createdId).toBe(9);
	});
});

describe('the page', () => {
	const open = (id: string) => load({ params: { id }, locals: { user: admin } } as never);

	it('loads a user, an empty one for `new`, and 404 for an unknown id', async () => {
		expect(await open('1')).toMatchObject({ own: true, account: { username: 'boss' } });
		expect(await open('new')).toMatchObject({ own: false, account: null });
		await expect(open('2x')).rejects.toMatchObject({ status: 404 });
	});

	it('returns no key of a layout, whose data it would hide on this page', async () => {
		const event = {
			locals: { user: { ...admin, prefs: {} } },
			url: new URL('http://km.test/settings/users/2'),
			depends: () => {}
		} as never;
		const layouts = Object.keys({ ...(await appData(event)), ...(await settingsData(event)) });
		expect(layouts).toContain('user');
		expect(Object.keys((await open('2')) as object).filter((k) => layouts.includes(k))).toEqual([]);
	});

	it('does not delete the own account', async () => {
		expect(await post('delete', '1')).toMatchObject({ status: 400 });
		await post('delete', '2');
		expect(m.deleteUser.mock.calls).toEqual([[2, 1]]);
	});

	it.each([
		['http://a.invalid/api/oidc', 'Traccar', true],
		['https://idp.invalid', 'Traccar', false],
		['https://other.invalid', 'OIDC', false],
		[null, '', false]
	])('says where an account of %s comes from and whether it signs in', async (issuer, source, signIn) => {
		m.listUsers.mockResolvedValue([stored({ oidcIssuer: issuer, oidcSub: issuer && '5' })]);
		expect(await open('2')).toMatchObject({ source, signIn });
	});
});
