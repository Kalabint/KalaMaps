import { env } from '$env/dynamic/private';

// Database configuration
export const dbConfig = {
	host: env.POSTGRES_HOST,
	port: parseInt(env.POSTGRES_PORT || '5445'),
	database: env.POSTGRES_DB,
	user: env.POSTGRES_USER,
	password: env.POSTGRES_PASSWORD,
	max: parseInt(env.POSTGRES_MAX_CONNECTIONS || '20'),
	idleTimeoutMillis: parseInt(env.POSTGRES_IDLE_TIMEOUT || '30000'),
	// Slowest indexed path (none+dir) benchmarks at ~430ms; 5s covers p95×3 with headroom.
	statement_timeout: 5000
} as const;

// Traccar API configuration
export const traccarConfig = {
	traccarUrl: env.TRACCAR_URL,
	apiUrl: env.TRACCAR_URL + '/api'
} as const;

// Fuposta (future_position_stats) service configuration
export const fupostaConfig = {
	baseUrl: env.FUPOSTA_BASE_URL ?? 'http://future_position_stats:5000'
} as const;

// MVT configuration
export const mvtConfig = {
	extent: parseInt(env.MVT_EXTENT || '4096'),
	buffer: parseInt(env.MVT_BUFFER || '256'),
	clip: env.MVT_CLIP === 'false' ? false : true
} as const;

// Layer configuration with explicit zoom ranges
export const kalaMapsLayerConfig = [
	{ minZoom: 0, maxZoom: 5, layerName: 'kalaMaps_8192m_2048min' },
	{ minZoom: 5, maxZoom: 9, layerName: 'kalaMaps_1024m_512min' },
	{ minZoom: 9, maxZoom: 10, layerName: 'kalaMaps_512m_256min' },
	{ minZoom: 10, maxZoom: 11, layerName: 'kalaMaps_256m_128min' },
	{ minZoom: 11, maxZoom: 12, layerName: 'kalaMaps_128m_64min' },
	{ minZoom: 12, maxZoom: 14, layerName: 'kalaMaps_64m_64min' },
	{ minZoom: 14, maxZoom: 18, layerName: 'kalaMaps_32m_64min' },
	{ minZoom: 18, maxZoom: 19, layerName: 'kalaMaps_16m_64min' },
	{ minZoom: 19, maxZoom: 21, layerName: 'kalaMaps_8m_64min' },
	{ minZoom: 21, maxZoom: 24, layerName: 'tc_positions' }
] as const;

// H3 resolution mapping
export const h3ResolutionMap = {
	0: parseInt(env.H3_RESOLUTION_0 || '6'),
	6: parseInt(env.H3_RESOLUTION_6 || '8'),
	8: parseInt(env.H3_RESOLUTION_8 || '9'),
	10: parseInt(env.H3_RESOLUTION_10 || '10'),
	11: parseInt(env.H3_RESOLUTION_11 || '11'),
	13: parseInt(env.H3_RESOLUTION_13 || '13')
} as const;

// OIDC configuration
export const oidcConfig = {
	enabled: env.OIDC_ENABLED === 'true',
	clientId: env.OIDC_CLIENT_ID || '',
	clientSecret: env.OIDC_CLIENT_SECRET || '',
	issuerUrl: env.OIDC_ISSUER_URL || '',
	// Internal base URL for container-to-container calls (token exchange, userinfo).
	// Falls back to issuerUrl when not set.
	internalBase: env.OIDC_INTERNAL_BASE || env.OIDC_ISSUER_URL || '',
	redirectUri: env.OIDC_REDIRECT_URI || ''
} as const;

interface OidcDiscovery {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
	userinfo_endpoint: string;
	jwks_uri: string;
}

// Discovery docs cached per internal base (DB config can have several providers
// over time). bustOidcCache() clears it when a connection is edited.
const _oidcDiscovery = new Map<string, OidcDiscovery>();

/** Fetch and cache the OIDC discovery document from the given internal base. */
export async function getOidcDiscovery(internalBase: string): Promise<OidcDiscovery> {
	const cached = _oidcDiscovery.get(internalBase);
	if (cached) return cached;
	const resp = await fetch(`${internalBase}/.well-known/openid-configuration`);
	if (!resp.ok) {
		throw new Error(`OIDC discovery failed: ${resp.status} ${resp.statusText}`);
	}
	const doc = (await resp.json()) as OidcDiscovery;
	_oidcDiscovery.set(internalBase, doc);
	return doc;
}

/** Invalidate the cached discovery docs (called when OIDC config is written). */
export function bustOidcCache(): void {
	_oidcDiscovery.clear();
}

/**
 * Rewrite a discovered endpoint URL to use the internal base host.
 * Discovery returns external (browser-facing) URLs; server-side calls must use
 * the internal container address. Anchored on the URL ORIGIN — only an endpoint
 * whose origin matches the issuer's is rewritten, so an issuer string appearing
 * in a path/query is never touched (an unanchored string-replace could).
 */
export function toInternalUrl(externalUrl: string, issuer: string, internalBase: string): string {
	if (!issuer || !internalBase) return externalUrl;
	try {
		const u = new URL(externalUrl);
		if (u.origin !== new URL(issuer).origin) return externalUrl;
		const int = new URL(internalBase);
		u.protocol = int.protocol;
		u.host = int.host;
		return u.toString();
	} catch {
		return externalUrl;
	}
}
