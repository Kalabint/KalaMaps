import { describe, it, expect, vi, beforeEach } from 'vitest';

// connections.ts reaches kalamaps_db only through kmQuery — mock that DB edge so
// the redaction (toView), provider lookup, and env-fallback logic all run for real
// against canned rows. No database needed.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn()
}));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import {
	listConnections,
	getConnection,
	resolveOidcConfig
} from '../../../src/lib/server/connections';

const kmQueryMock = vi.mocked(kmQuery);

// A fully-populated ConnectionRow as the DB would return it (snake_case, secrets present).
function makeRow(overrides: Record<string, unknown> = {}) {
	return {
		server_id: 'traccar',
		name: 'Traccar',
		api_url: 'https://traccar.example/api',
		internal_base: 'http://traccar_server:8082',
		service_token: 'super-secret-service-token',
		oidc_issuer: 'https://traccar.example',
		oidc_client_id: 'kalamaps',
		oidc_client_secret: 'super-secret-oidc-secret',
		oidc_redirect_uri: 'https://kalamaps.example/auth/callback',
		oidc_enabled: true,
		enabled: true,
		created_at: new Date('2026-01-01T00:00:00.000Z'),
		...overrides
	};
}

describe('connections secret redaction (ConnectionView)', () => {
	beforeEach(() => {
		kmQueryMock.mockReset();
	});

	it('listConnections never leaks service_token or oidc_client_secret', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [makeRow()] } as never);

		const views = await listConnections();
		expect(views).toHaveLength(1);
		const view = views[0];

		// The raw secret strings must not appear anywhere on the public view.
		const serialized = JSON.stringify(view);
		expect(serialized).not.toContain('super-secret-service-token');
		expect(serialized).not.toContain('super-secret-oidc-secret');
		expect(view).not.toHaveProperty('service_token');
		expect(view).not.toHaveProperty('serviceToken');
		expect(view).not.toHaveProperty('oidc_client_secret');
		expect(view).not.toHaveProperty('oidcClientSecret');

		// Presence flags expose only the fact that a secret is stored.
		expect(view.hasServiceToken).toBe(true);
		expect(view.hasOidcSecret).toBe(true);
	});

	it('getConnection never leaks secrets and maps fields onto the public view', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [makeRow()] } as never);

		const view = await getConnection('traccar');
		expect(view).not.toBeNull();
		const serialized = JSON.stringify(view);
		expect(serialized).not.toContain('super-secret-service-token');
		expect(serialized).not.toContain('super-secret-oidc-secret');

		expect(view).toMatchObject({
			serverId: 'traccar',
			name: 'Traccar',
			apiUrl: 'https://traccar.example/api',
			internalBase: 'http://traccar_server:8082',
			oidcIssuer: 'https://traccar.example',
			oidcClientId: 'kalamaps',
			oidcRedirectUri: 'https://kalamaps.example/auth/callback',
			oidcEnabled: true,
			enabled: true,
			hasServiceToken: true,
			hasOidcSecret: true
		});
		expect(view?.createdAt).toBe('2026-01-01T00:00:00.000Z');
	});

	it('getConnection returns null when the row is absent', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		expect(await getConnection('nope')).toBeNull();
	});

	it('has* flags are false for a null stored secret', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [makeRow({ service_token: null, oidc_client_secret: null })]
		} as never);

		const view = (await listConnections())[0];
		expect(view.hasServiceToken).toBe(false);
		expect(view.hasOidcSecret).toBe(false);
	});

	it('has* flags are false for an empty-string stored secret', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [makeRow({ service_token: '', oidc_client_secret: '' })]
		} as never);

		const view = (await listConnections())[0];
		expect(view.hasServiceToken).toBe(false);
		expect(view.hasOidcSecret).toBe(false);
	});

	it('has* flags are true for a non-empty stored secret', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [makeRow({ service_token: 'x', oidc_client_secret: 'y' })]
		} as never);

		const view = (await listConnections())[0];
		expect(view.hasServiceToken).toBe(true);
		expect(view.hasOidcSecret).toBe(true);
	});
});

describe('resolveOidcConfig — DB provider path', () => {
	beforeEach(() => {
		kmQueryMock.mockReset();
	});

	it('returns the enabled DB provider values with enabled=true', async () => {
		// getOidcProvider runs the enabled-row query and gets a full row back.
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [makeRow()] } as never);

		const cfg = await resolveOidcConfig();
		expect(cfg.enabled).toBe(true);
		expect(cfg.clientId).toBe('kalamaps');
		expect(cfg.clientSecret).toBe('super-secret-oidc-secret');
		expect(cfg.issuer).toBe('https://traccar.example');
		expect(cfg.internalBase).toBe('http://traccar_server:8082');
		expect(cfg.redirectUri).toBe('https://kalamaps.example/auth/callback');
		// login provenance: the row's server_id + its REST base normalized to <base>/api
		// (internal_base preferred; it carries no /api suffix -> one gets appended)
		expect(cfg.serverId).toBe('traccar');
		expect(cfg.restApiBase).toBe('http://traccar_server:8082/api');
	});

	it('falls back internalBase to the issuer when the DB row has none', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [makeRow({ internal_base: null })]
		} as never);

		const cfg = await resolveOidcConfig();
		expect(cfg.enabled).toBe(true);
		expect(cfg.internalBase).toBe('https://traccar.example');
		// restApiBase falls to api_url, which already carries /api (loader convention,
		// appended verbatim) — no double /api
		expect(cfg.restApiBase).toBe('https://traccar.example/api');
	});

	it('restApiBase is null when the IdP row is not a data source', async () => {
		kmQueryMock.mockResolvedValueOnce({
			rowCount: 1,
			rows: [makeRow({ internal_base: null, api_url: null })]
		} as never);

		const cfg = await resolveOidcConfig();
		expect(cfg.serverId).toBe('traccar');
		expect(cfg.restApiBase).toBeNull();
	});
});

describe('resolveOidcConfig — env fallback path (no enabled DB row)', () => {
	const ENV_KEYS = [
		'OIDC_ENABLED',
		'OIDC_CLIENT_ID',
		'OIDC_CLIENT_SECRET',
		'OIDC_ISSUER_URL',
		'OIDC_INTERNAL_BASE',
		'OIDC_REDIRECT_URI'
	];
	const saved: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const k of ENV_KEYS) saved[k] = process.env[k];
		kmQueryMock.mockReset();
	});

	function restoreEnv() {
		for (const k of ENV_KEYS) {
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k] as string;
		}
	}

	// oidcConfig is captured from env at config-module load, so we set env first,
	// reset the module registry, then dynamically re-import config + connections so
	// the fresh modules read our env. kalamaps_db stays mocked across the reset.
	async function importWithEnv(envVars: Record<string, string>) {
		for (const [k, v] of Object.entries(envVars)) process.env[k] = v;
		vi.resetModules();
		vi.doMock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: kmQueryMock }));
		const mod = await import('../../../src/lib/server/connections');
		return mod;
	}

	it('uses the env values (enabled=true) when no enabled DB row exists', async () => {
		// getOidcProvider finds no enabled row -> env fallback.
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		const { resolveOidcConfig: resolve } = await importWithEnv({
			OIDC_ENABLED: 'true',
			OIDC_CLIENT_ID: 'env-client',
			OIDC_CLIENT_SECRET: 'env-secret',
			OIDC_ISSUER_URL: 'https://idp.env.example',
			OIDC_INTERNAL_BASE: 'http://idp_internal:8082',
			OIDC_REDIRECT_URI: 'https://kalamaps.example/cb'
		});

		const cfg = await resolve();
		expect(cfg.enabled).toBe(true); // OIDC_ENABLED === 'true'
		expect(cfg.clientId).toBe('env-client');
		expect(cfg.clientSecret).toBe('env-secret');
		expect(cfg.issuer).toBe('https://idp.env.example');
		expect(cfg.internalBase).toBe('http://idp_internal:8082');
		expect(cfg.redirectUri).toBe('https://kalamaps.example/cb');
		// env fallback carries no provenance — the callback's device import falls
		// back to the transitional 'traccar' identity + env REST base
		expect(cfg.serverId).toBeNull();
		expect(cfg.restApiBase).toBeNull();

		restoreEnv();
	});

	it('enabled is false in the env fallback when OIDC_ENABLED is not "true"', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);

		const { resolveOidcConfig: resolve } = await importWithEnv({
			OIDC_ENABLED: 'false',
			OIDC_CLIENT_ID: 'env-client',
			OIDC_ISSUER_URL: 'https://idp.env.example'
		});

		const cfg = await resolve();
		expect(cfg.enabled).toBe(false);

		restoreEnv();
	});
});
