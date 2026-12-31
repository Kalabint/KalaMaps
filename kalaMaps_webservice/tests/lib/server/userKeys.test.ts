import { describe, it, expect, vi, beforeEach } from 'vitest';

// What keys a connection's accounts, and when the keys move: the DB edge is a stub.
const client = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(async () => ({ rowCount: 0, rows: [] })),
	kmTransaction: vi.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client))
}));
const env = vi.hoisted(() => ({ enabled: false, issuerUrl: '' }));
vi.mock('$lib/server/config', () => ({ oidcConfig: env, bustOidcCache: vi.fn() }));

import { upsertConnection, userIssuer } from '../../../src/lib/server/connections';

const ISSUER = 'https://login.example';
const KEY = 'https://host.example/api/oidc';
const API = 'https://host.example/api';

/** Saves a connection over the stored row; returns the UPDATEs of the keys. */
async function save(
	before: { api_url: string; oidc_issuer: string | null } | null,
	input: { apiUrl: string; oidcIssuer: string | null }
) {
	client.query.mockReset().mockResolvedValue({ rows: before ? [before] : [] });
	await upsertConnection({ serverId: 'abc', ...input });
	return client.query.mock.calls.filter((c) => String(c[0]).startsWith('UPDATE'));
}

describe('moving the keys of synced accounts', () => {
	it('moves accounts and markers to the first issuer, leaving taken keys', async () => {
		const moves = await save(
			{ api_url: API, oidc_issuer: null },
			{ apiUrl: `${API}/`, oidcIssuer: ISSUER }
		);
		expect(moves.map((c) => String(c[0]).split(' ')[1])).toEqual(['km_users', 'km_deleted_users']);
		for (const [sql, params] of moves) {
			expect(sql).toContain('NOT EXISTS');
			expect(params).toEqual([KEY, ISSUER]);
		}
	});

	it('moves nothing on another issuer, another address or a new connection', async () => {
		expect(
			await save({ api_url: API, oidc_issuer: 'https://old' }, { apiUrl: API, oidcIssuer: ISSUER })
		).toEqual([]);
		expect(
			await save(
				{ api_url: API, oidc_issuer: null },
				{ apiUrl: 'https://other.example/api', oidcIssuer: ISSUER }
			)
		).toEqual([]);
		expect(await save(null, { apiUrl: API, oidcIssuer: ISSUER })).toEqual([]);
		expect(
			await save({ api_url: API, oidc_issuer: null }, { apiUrl: API, oidcIssuer: null })
		).toEqual([]);
	});
});

describe('userIssuer', () => {
	beforeEach(() => {
		env.enabled = false;
		env.issuerUrl = '';
	});
	const key = (apiUrl: string, oidcIssuer: string | null = null, serverId = 'abc') =>
		userIssuer({ serverId, apiUrl, oidcIssuer });

	it('is the issuer, else the address Traccar itself signs in under', async () => {
		expect(await key(API, ISSUER)).toBe(ISSUER);
		expect(await key('Https://Host.Example/api/')).toBe(KEY);
		expect(await key(API)).toBe(KEY);
		await expect(key('host')).rejects.toThrow(/web address/);
	});

	it('is the .env issuer for the connection its logins are keyed to', async () => {
		env.enabled = true;
		env.issuerUrl = ISSUER;
		expect(await key(API, null, 'traccar')).toBe(ISSUER);
		expect(await key(API)).toBe(KEY);
	});
});
