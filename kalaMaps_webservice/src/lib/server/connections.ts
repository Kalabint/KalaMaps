import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { oidcConfig, bustOidcCache } from '$lib/server/config';
import { traccarOwnIssuer } from '$lib/shared/relayDb';
import { readTraccarToken } from '$lib/server/traccarToken';

/**
 * km_connections — external systems KalaMaps talks to: a Traccar data source
 * and/or an OIDC IdP, roles by nullable column. The server-manager UI owns CRUD
 * here; the loader reads data-source rows in Python (not via this module), and
 * the auth layer reads the enabled IdP row server-side for token exchange.
 *
 * Secrets (`service_token`, `oidc_client_secret`) are WRITE-ONLY: the list/read
 * surface never returns them, only `has*` presence flags. `getOidcProvider` is
 * the one server-only path that returns `oidc_client_secret`, for the callback.
 */

/** Public shape — secrets redacted to presence flags. Safe for the admin UI. */
export interface ConnectionView {
	serverId: string;
	name: string;
	apiUrl: string | null;
	internalBase: string | null;
	hasServiceToken: boolean;
	/**
	 * ISO date the stored service token expires, read from the token itself; null
	 * when there is none or it carries no date (a static service account token).
	 */
	tokenExpiresAt: string | null;
	oidcIssuer: string | null;
	oidcClientId: string | null;
	hasOidcSecret: boolean;
	oidcRedirectUri: string | null;
	oidcEnabled: boolean;
	enabled: boolean;
	/** ISO timestamp the loader last saw Traccar reject this token (401); null = ok. */
	lastAuthError: string | null;
	/** Devices known for this server (km_devices); 0 when not a data source / unsynced. */
	deviceCount: number;
	/** Newest fix across this server's devices (km_devices.last_fixtime); null if none. */
	lastFixtime: string | null;
	createdAt: string;
}

interface ConnectionRow {
	server_id: string;
	name: string;
	api_url: string | null;
	internal_base: string | null;
	service_token: string | null;
	oidc_issuer: string | null;
	oidc_client_id: string | null;
	oidc_client_secret: string | null;
	oidc_redirect_uri: string | null;
	oidc_enabled: boolean;
	enabled: boolean;
	last_auth_error: Date | null;
	created_at: Date;
}

interface ConnectionListRow extends ConnectionRow {
	device_count: string; // bigint count(*) -> string from node-postgres
	last_fixtime: Date | null;
}

function toView(
	r: ConnectionRow,
	deviceCount = 0,
	lastFixtime: Date | null = null
): ConnectionView {
	return {
		serverId: r.server_id,
		name: r.name,
		apiUrl: r.api_url,
		internalBase: r.internal_base,
		hasServiceToken: r.service_token !== null && r.service_token !== '',
		tokenExpiresAt: readTraccarToken(r.service_token ?? '')?.expiresAt?.toISOString() ?? null,
		oidcIssuer: r.oidc_issuer,
		oidcClientId: r.oidc_client_id,
		hasOidcSecret: r.oidc_client_secret !== null && r.oidc_client_secret !== '',
		oidcRedirectUri: r.oidc_redirect_uri,
		oidcEnabled: r.oidc_enabled,
		enabled: r.enabled,
		lastAuthError: r.last_auth_error ? r.last_auth_error.toISOString() : null,
		deviceCount,
		lastFixtime: lastFixtime ? lastFixtime.toISOString() : null,
		createdAt: r.created_at.toISOString()
	};
}

export interface DuplicateServerPair {
	serverA: string;
	serverB: string;
	sharedDevices: number;
}

/**
 * Likely-same-physical-Traccar detector: two ENABLED connections whose device
 * rosters share Traccar uniqueIds (IMEI etc. — the physical-tracker
 * fingerprint; numeric device ids restart at 1 per server and mean nothing
 * across them). Floor of 2: ONE shared identifier can be a tracker
 * legitimately re-registered on a second server, several is the same server.
 * Double-enabling one server double-ingests the overlap and double-counts it
 * in the h3 aggregates.
 */
export async function duplicateServerPairs(): Promise<DuplicateServerPair[]> {
	const r = await kmQuery<{ server_a: string; server_b: string; shared: string }>(
		`SELECT a.server_id AS server_a, b.server_id AS server_b, count(*) AS shared
		   FROM km_devices a
		   JOIN km_devices b
		     ON b.unique_id = a.unique_id AND b.server_id > a.server_id
		   JOIN km_connections ca ON ca.server_id = a.server_id AND ca.enabled
		   JOIN km_connections cb ON cb.server_id = b.server_id AND cb.enabled
		  WHERE a.unique_id IS NOT NULL AND a.unique_id <> ''
		  GROUP BY 1, 2
		 HAVING count(*) >= 2`
	);
	return r.rows.map((row) => ({
		serverA: row.server_a,
		serverB: row.server_b,
		sharedDevices: Number(row.shared)
	}));
}

export async function listConnections(): Promise<ConnectionView[]> {
	// device_count + last_fixtime per server from km_devices (small, keyed on server_id)
	// so the list can show each data source's reach + freshness cheaply.
	const r = await kmQuery<ConnectionListRow>(
		`SELECT c.*, COALESCE(d.cnt, 0) AS device_count, d.last_fixtime
		   FROM km_connections c
		   LEFT JOIN (
		     SELECT server_id, count(*) AS cnt, max(last_fixtime) AS last_fixtime
		       FROM km_devices GROUP BY server_id
		   ) d ON d.server_id = c.server_id
		  ORDER BY c.server_id`
	);
	return r.rows.map((row) => toView(row, Number(row.device_count), row.last_fixtime));
}

const sameUrl = (a: string | null | undefined, b: string | null | undefined): boolean => {
	const norm = (u: string | null | undefined) =>
		(u ? (URL.parse(u)?.href ?? u) : '').replace(/\/+$/, '');
	return norm(a) !== '' && norm(a) === norm(b);
};

/** Accounts and deleted-account markers follow their connection to its first issuer. */
async function moveUserKeys(
	c: Parameters<Parameters<typeof kmTransaction>[0]>[0],
	from: string | null,
	to: string
): Promise<void> {
	if (!from || from === to) return;
	for (const table of ['km_users', 'km_deleted_users']) {
		await c.query(
			`UPDATE ${table} a SET oidc_issuer = $2
			  WHERE a.oidc_issuer = $1 AND NOT EXISTS (
			        SELECT 1 FROM ${table} b WHERE b.oidc_issuer = $2 AND b.oidc_sub = a.oidc_sub)`,
			[from, to]
		);
	}
}

/**
 * What keys the accounts synced from a connection (km_users.oidc_issuer): its issuer,
 * else Traccar's own address. The `.env` provider, while no connection has one, is
 * the issuer of 'traccar', where its logins are keyed (resolveOidcConfig).
 */
export async function userIssuer(c: {
	serverId: string;
	apiUrl: string;
	oidcIssuer: string | null;
}): Promise<string> {
	if (c.oidcIssuer) return c.oidcIssuer;
	if (c.serverId === 'traccar' && oidcConfig.enabled && oidcConfig.issuerUrl) {
		if (!(await getOidcProvider())) return oidcConfig.issuerUrl;
	}
	const own = traccarOwnIssuer(c.apiUrl);
	if (!own) throw new Error('The API URL is not a web address.');
	return own;
}

/**
 * Upsert a connection. Secret fields are only written when a non-empty value is
 * supplied — passing `undefined`/`null`/'' leaves the stored secret untouched,
 * so the UI can save edits without re-sending (or wiping) a secret it never sees.
 */
export interface ConnectionInput {
	serverId: string;
	name?: string;
	apiUrl?: string | null;
	internalBase?: string | null;
	serviceToken?: string | null;
	oidcIssuer?: string | null;
	oidcClientId?: string | null;
	oidcClientSecret?: string | null;
	oidcRedirectUri?: string | null;
	oidcEnabled?: boolean;
	enabled?: boolean;
}

export async function upsertConnection(input: ConnectionInput): Promise<void> {
	await kmTransaction(async (c) => {
		const old = await c.query<{ api_url: string | null; oidc_issuer: string | null }>(
			'SELECT api_url, oidc_issuer FROM km_connections WHERE server_id = $1 FOR UPDATE',
			[input.serverId]
		);
		await c.query(
			`INSERT INTO km_connections
		   (server_id, name, api_url, internal_base, service_token,
		    oidc_issuer, oidc_client_id, oidc_client_secret, oidc_redirect_uri, oidc_enabled, enabled)
		 VALUES ($1, COALESCE($2,''), $3, $4, $5, $6, $7, $8, $9, COALESCE($10,false), COALESCE($11,false))
		 ON CONFLICT (server_id) DO UPDATE SET
		   name          = COALESCE($2, km_connections.name),
		   api_url       = $3,
		   internal_base = $4,
		   -- secret: keep existing when the incoming value is NULL/empty
		   service_token = COALESCE(NULLIF($5, ''), km_connections.service_token),
		   oidc_issuer    = $6,
		   oidc_client_id = $7,
		   oidc_client_secret = COALESCE(NULLIF($8, ''), km_connections.oidc_client_secret),
		   oidc_redirect_uri = $9,
		   oidc_enabled = COALESCE($10, km_connections.oidc_enabled),
		   enabled      = COALESCE($11, km_connections.enabled)`,
			[
				input.serverId,
				input.name ?? null,
				input.apiUrl ?? null,
				input.internalBase ?? null,
				input.serviceToken ?? null,
				input.oidcIssuer ?? null,
				input.oidcClientId ?? null,
				input.oidcClientSecret ?? null,
				input.oidcRedirectUri ?? null,
				input.oidcEnabled ?? null,
				input.enabled ?? null
			]
		);
		const prev = old.rows[0];
		if (prev && !prev.oidc_issuer && input.oidcIssuer && sameUrl(prev.api_url, input.apiUrl)) {
			await moveUserKeys(c, traccarOwnIssuer(prev.api_url), input.oidcIssuer);
		}
	});
	// DB-stored OIDC config is cached in-process (discovery doc); invalidate so a
	// connection edit takes effect without a restart.
	bustOidcCache();
}

export async function deleteConnection(serverId: string): Promise<void> {
	await kmQuery('DELETE FROM km_connections WHERE server_id = $1', [serverId]);
}

/** Server-only: a connection's data-source credentials (token NOT redacted), for
 * the device-registry sync. Null when the row has no API URL or token. */
export interface DataSource {
	serverId: string;
	apiUrl: string;
	serviceToken: string;
	enabled: boolean;
	/** The configured issuer; userIssuer() says what keys this row's synced accounts. */
	oidcIssuer: string | null;
}

export async function getDataSource(serverId: string): Promise<DataSource | null> {
	const r = await kmQuery<ConnectionRow>('SELECT * FROM km_connections WHERE server_id = $1', [
		serverId
	]);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];
	if (!row.api_url || !row.service_token) return null;
	return {
		serverId: row.server_id,
		apiUrl: row.api_url,
		serviceToken: row.service_token,
		enabled: row.enabled,
		oidcIssuer: row.oidc_issuer
	};
}

/** Server-only: the enabled IdP row WITH its client secret, for OIDC token
 * exchange. Returns null when no IdP is configured/enabled. Single provider in
 * practice (lowest server_id wins if several are enabled). */
export interface OidcProvider {
	serverId: string;
	issuer: string;
	clientId: string;
	clientSecret: string;
	redirectUri: string;
	internalBase: string | null;
	/** The row's data-source REST url (WITH /api, loader convention); null if not a data source. */
	apiUrl: string | null;
}

export async function getOidcProvider(): Promise<OidcProvider | null> {
	const r = await kmQuery<ConnectionRow>(
		`SELECT * FROM km_connections
		 WHERE oidc_enabled = true AND oidc_issuer IS NOT NULL AND oidc_client_id IS NOT NULL
		 ORDER BY server_id LIMIT 1`
	);
	if (r.rowCount === 0) return null;
	const row = r.rows[0];
	return {
		serverId: row.server_id,
		issuer: row.oidc_issuer!,
		clientId: row.oidc_client_id!,
		clientSecret: row.oidc_client_secret ?? '',
		redirectUri: row.oidc_redirect_uri ?? '',
		internalBase: row.internal_base,
		apiUrl: row.api_url
	};
}

/**
 * Effective OIDC config for the login/callback paths: the DB-configured provider
 * if one is enabled, else the legacy `.env` values (transitional — env keeps the
 * currently-working OIDC alive until an admin configures a connection in the
 * server-manager UI, after which the DB row wins).
 */
export interface EffectiveOidc {
	enabled: boolean;
	clientId: string;
	clientSecret: string;
	issuer: string;
	internalBase: string;
	redirectUri: string;
	/** Login-provenance connection (km_connections.server_id); null on the env fallback. */
	serverId: string | null;
	/** The provenance row's Traccar REST base WITH /api, server-side reachable
	 * (internal_base preferred over api_url); null when the row is not a data
	 * source or on the env fallback. */
	restApiBase: string | null;
}

/** <base or base/api> -> <base>/api — normalizes internal_base (no /api) and
 * api_url (with /api) to the REST convention the /devices import needs. */
function toRestApiBase(internalBase: string | null, apiUrl: string | null): string | null {
	const raw = internalBase || apiUrl;
	if (!raw) return null;
	return raw.replace(/\/+$/, '').replace(/\/api$/, '') + '/api';
}

export async function resolveOidcConfig(): Promise<EffectiveOidc> {
	const db = await getOidcProvider();
	if (db) {
		return {
			enabled: true,
			clientId: db.clientId,
			clientSecret: db.clientSecret,
			issuer: db.issuer,
			internalBase: db.internalBase || db.issuer,
			redirectUri: db.redirectUri,
			serverId: db.serverId,
			restApiBase: toRestApiBase(db.internalBase, db.apiUrl)
		};
	}
	return {
		enabled: oidcConfig.enabled,
		clientId: oidcConfig.clientId,
		clientSecret: oidcConfig.clientSecret,
		issuer: oidcConfig.issuerUrl,
		internalBase: oidcConfig.internalBase,
		redirectUri: oidcConfig.redirectUri,
		serverId: null,
		restApiBase: null
	};
}
