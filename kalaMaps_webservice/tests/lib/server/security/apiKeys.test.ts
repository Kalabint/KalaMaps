import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = { query: vi.fn() };
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(),
	kmTransaction: vi.fn((fn: (c: unknown) => unknown) => fn(client))
}));
vi.mock('$lib/server/devices', () => ({ importDevicesForUser: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import {
	bearerKey,
	createKey,
	deleteKey,
	listKeys,
	MAX_KEYS_PER_USER,
	validateKey
} from '$lib/server/security/apiKeys';
import { redactToken } from '$lib/server/security/redactToken';
import { updateUser } from '$lib/server/users';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const KEY = 'kmk_' + 'a'.repeat(43);
const flat = (sql: unknown) => String(sql).replace(/\s+/g, ' ');
const req = (authorization?: string) =>
	new Request('http://192.0.2.10/api/devices', {
		headers: authorization ? { authorization } : {}
	});

const INFO = {
	id: '4',
	name: 'n',
	hint: 'abcd',
	created_at: new Date('2026-01-01T00:00:00Z'),
	expires_at: null,
	last_used_at: null
};

beforeEach(() => {
	vi.mocked(kmQuery).mockReset();
	client.query.mockReset();
});

describe('bearerKey', () => {
	it('takes anything that starts like a key, so a damaged one is not passed over', () => {
		expect(bearerKey(req(`Bearer ${KEY}`))).toBe(KEY);
		expect(bearerKey(req(`bearer   ${KEY}`))).toBe(KEY);
		expect(bearerKey(req('Bearer kmk_short and more'))).toBe('kmk_short and more');
	});

	it('leaves other credentials alone', () => {
		expect(bearerKey(req())).toBeNull();
		expect(bearerKey(req('Bearer traccar-token'))).toBeNull();
		expect(bearerKey(req(`Basic ${KEY}`))).toBeNull();
		expect(bearerKey(req(KEY))).toBeNull();
	});
});

describe('validateKey', () => {
	it('looks the key up by its hash, live and with a live account', async () => {
		vi.mocked(kmQuery).mockResolvedValue({ rows: [], rowCount: 0 } as never);
		expect(await validateKey(KEY)).toBeNull();
		const [sql, params] = vi.mocked(kmQuery).mock.calls[0];
		expect(params).toEqual([sha(KEY)]);
		expect(flat(sql)).toContain('k.expires_at IS NULL OR k.expires_at > now()');
		expect(flat(sql)).toContain('NOT u.disabled');
		expect(flat(sql)).toContain('u.expires_at IS NULL OR u.expires_at > now()');
		expect(flat(sql)).toContain('NOT u.service');
	});

	it('does not query for a text that cannot be a key', async () => {
		for (const bad of ['kmk_', 'kmk_' + 'a'.repeat(42), 'kmk_' + 'a'.repeat(44), KEY + ' x']) {
			expect(await validateKey(bad)).toBeNull();
		}
		expect(kmQuery).not.toHaveBeenCalled();
	});

	it('records the use at most once a minute', async () => {
		const row = (last: Date | null) => ({
			rows: [{ key_id: '4', last_used_at: last, id: '7', username: 'u', is_admin: false }],
			rowCount: 1
		});
		const writes = () =>
			vi.mocked(kmQuery).mock.calls.filter(([s]) => String(s).startsWith('UPDATE')).length;

		vi.mocked(kmQuery).mockResolvedValue(row(new Date(Date.now() - 5_000)) as never);
		expect((await validateKey(KEY))?.user.id).toBe(7);
		expect(writes()).toBe(0);

		vi.mocked(kmQuery).mockResolvedValue(row(new Date(Date.now() - 90_000)) as never);
		await validateKey(KEY);
		expect(writes()).toBe(1);
		const update = vi.mocked(kmQuery).mock.calls.at(-1)!;
		expect(flat(update[0])).toContain("last_used_at < now() - interval '1 minute'");
	});

	it('still answers when the use cannot be recorded', async () => {
		vi.mocked(kmQuery)
			.mockResolvedValueOnce({
				rows: [{ key_id: '4', last_used_at: null, id: '7' }],
				rowCount: 1
			} as never)
			.mockRejectedValueOnce(new Error('read only'));
		expect(await validateKey(KEY)).not.toBeNull();
	});
});

describe('createKey', () => {
	const db = (sessions: number, keys: number) =>
		client.query.mockImplementation(async (sql: string) => {
			if (sql.includes('km_sessions')) return { rowCount: sessions, rows: [] };
			if (sql.includes('count(*)')) return { rows: [{ n: keys }] };
			if (sql.includes('INSERT')) return { rows: [INFO] };
			return { rows: [] };
		});
	const inserted = () => client.query.mock.calls.find(([s]) => String(s).includes('INSERT'));

	it('stores the hash and the last 4 characters, never the key', async () => {
		db(1, 0);
		const made = await createKey(7, 'session', 'n', '90d');
		if (!made.ok) throw new Error('refused');
		expect(made.key).toMatch(/^kmk_[\w-]{43}$/);
		const params = inserted()![1] as unknown[];
		expect(params).toEqual([7, 'n', sha(made.key), made.key.slice(-4), 90]);
		expect(JSON.stringify(client.query.mock.calls)).not.toContain(made.key);
		expect(client.query.mock.calls[0][0]).toContain('FOR UPDATE');
	});

	it('gives no expiry for "never"', async () => {
		db(1, 0);
		await createKey(7, 'session', 'n', 'never');
		expect((inserted()![1] as unknown[])[4]).toBeNull();
	});

	it('makes two different keys', async () => {
		db(1, 0);
		const a = await createKey(7, 's', 'n', '30d');
		const b = await createKey(7, 's', 'n', '30d');
		expect(a.ok && b.ok && a.key !== b.key).toBe(true);
	});

	it('refuses past the limit', async () => {
		db(1, MAX_KEYS_PER_USER);
		expect(await createKey(7, 's', 'n', '30d')).toEqual({ ok: false, reason: 'limit' });
		expect(inserted()).toBeUndefined();
	});

	it('refuses when the session ended meanwhile', async () => {
		db(0, 0);
		expect(await createKey(7, 's', 'n', '30d')).toEqual({ ok: false, reason: 'signed-out' });
		expect(inserted()).toBeUndefined();
	});
});

describe('own keys only', () => {
	it('lists and deletes by the owner', async () => {
		vi.mocked(kmQuery).mockResolvedValue({ rows: [INFO], rowCount: 1 } as never);
		const [k] = await listKeys(7);
		expect(k).toMatchObject({ id: 4, hint: 'abcd', expiresAt: null });
		expect(JSON.stringify(k)).not.toContain('token');
		expect(vi.mocked(kmQuery).mock.calls[0][1]).toEqual([7]);

		vi.mocked(kmQuery).mockResolvedValue({ rows: [], rowCount: 0 } as never);
		expect(await deleteKey(7, 4)).toBeNull();
		const [sql, params] = vi.mocked(kmQuery).mock.calls.at(-1)!;
		expect(flat(sql)).toContain('WHERE id = $1 AND user_id = $2');
		expect(params).toEqual([4, 7]);
	});
});

describe('an account change that ends sessions ends the keys', () => {
	const fields = {
		name: 'n',
		email: '',
		isAdmin: false,
		disabled: false,
		expiresAt: null,
		readonly: false
	};
	const deleted = async (change: object, wasBlocked = false) => {
		client.query.mockReset();
		client.query.mockResolvedValue({ rows: [{ was_blocked: wasBlocked }] });
		await updateUser(7, { ...fields, ...change });
		return client.query.mock.calls.some(([s]) => String(s).includes('DELETE FROM km_api_keys'));
	};

	it('on disable, password reset, expiry in the past, and after a lapse', async () => {
		expect(await deleted({ disabled: true })).toBe(true);
		expect(await deleted({ passwordHash: 'h' })).toBe(true);
		expect(await deleted({ expiresAt: new Date(0) })).toBe(true);
		expect(await deleted({}, true)).toBe(true);
		expect(await deleted({ name: 'other' })).toBe(false);
	});
});

describe('redactToken', () => {
	it('masks a key put into a path', () => {
		expect(redactToken(`/api/devices/${KEY}`)).toBe('/api/devices/kmk_<key>');
	});
});
