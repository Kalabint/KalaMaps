import { dev } from '$app/environment';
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

// Server configuration
export const serverConfig = {
	port: parseInt(env.PORT || '3000'),
	host: env.HOST || '0.0.0.0',
	env: env.NODE_ENV || 'development',
	isDev: dev
} as const;

// Security configuration
export const securityConfig = {
	sessionSecret: env.SESSION_SECRET,
	jwtSecret: env.JWT_SECRET,
	corsOrigin: env.CORS_ORIGIN || 'http://localhost:5173'
} as const;

// Cache configuration
export const cacheConfig = {
	ttl: parseInt(env.CACHE_TTL || '3600'),
	maxSize: parseInt(env.CACHE_MAX_SIZE || '1000')
} as const;

// Logging configuration
export const logConfig = {
	level: env.LOG_LEVEL || 'debug',
	format: env.LOG_FORMAT || 'json'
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
	0: parseInt(env.H3_RESOLUTION_0 || '6'), // ~1km cells
	6: parseInt(env.H3_RESOLUTION_6 || '8'), // ~500m cells
	8: parseInt(env.H3_RESOLUTION_8 || '9'), // ~150m cells
	10: parseInt(env.H3_RESOLUTION_10 || '10'), // ~75m cells
	11: parseInt(env.H3_RESOLUTION_11 || '11'), // ~35m cells
	13: parseInt(env.H3_RESOLUTION_13 || '13') // ~10m cells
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

let _oidcDiscovery: OidcDiscovery | null = null;

/** Fetch and cache the OIDC discovery document from the internal Traccar URL. */
export async function getOidcDiscovery(): Promise<OidcDiscovery> {
	if (_oidcDiscovery) return _oidcDiscovery;
	const base = oidcConfig.internalBase;
	const resp = await fetch(`${base}/.well-known/openid-configuration`);
	if (!resp.ok) {
		throw new Error(`OIDC discovery failed: ${resp.status} ${resp.statusText}`);
	}
	_oidcDiscovery = (await resp.json()) as OidcDiscovery;
	return _oidcDiscovery;
}

/**
 * Rewrite a discovered endpoint URL to use the internal base URL.
 * Discovery returns external URLs (browser-facing host); server-side calls must
 * use the internal container address.
 */
export function toInternalUrl(externalUrl: string): string {
	if (!oidcConfig.internalBase || !oidcConfig.issuerUrl) return externalUrl;
	return externalUrl.replace(oidcConfig.issuerUrl, oidcConfig.internalBase);
}
