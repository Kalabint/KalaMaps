import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';

// Database configuration
export const dbConfig = {
	host: env.POSTGRES_HOST,
	port: parseInt(env.POSTGRES_PORT || '5445'),
	// no `database` here — the app connects to kalamaps_db (KM_DB) and bootstraps it
	// via the default `postgres` maintenance DB.
	user: env.POSTGRES_USER,
	password: env.POSTGRES_PASSWORD,
	idleTimeoutMillis: parseInt(env.POSTGRES_IDLE_TIMEOUT || '30000'),
	// Slowest indexed path (none+dir) benchmarks at ~430ms; 5s covers p95×3 with headroom.
	statement_timeout: 5000
} as const;

// Traccar API configuration
export const traccarConfig = {
	traccarUrl: env.TRACCAR_URL,
	apiUrl: env.TRACCAR_URL + '/api'
} as const;

// Fuposta (future-position-stats) service configuration
export const fupostaConfig = {
	baseUrl: env.FUPOSTA_BASE_URL ?? 'http://kalamaps_fuposta:5000'
} as const;

// MVT configuration
export const mvtConfig = {
	extent: parseInt(env.MVT_EXTENT || '4096'),
	buffer: parseInt(env.MVT_BUFFER || '256'),
	clip: env.MVT_CLIP === 'false' ? false : true
} as const;

// (legacy kalaMapsLayerConfig removed — the map MVT + trip-replay read km_pruned
// with the zoom->LOD mapping in km_tiers; see resolvePrunedTier.)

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

// Discovery docs cached per internal base + issuer (DB config can have several providers
// over time). bustOidcCache() clears it when a connection is edited.
const _oidcDiscovery = new Map<string, OidcDiscovery>();

const trimSlash = (u: string) => u.replace(/\/+$/, '');

/**
 * Checks a fetched discovery document against the configured issuer: doc.issuer must equal
 * it (trailing slash ignored, OIDC Discovery 1.0 section 4.3), and the authorization, token
 * and userinfo endpoints must be http(s) URLs on the issuer's origin, the origin
 * toInternalUrl assumes when it rewrites them to the internal base. Throws naming the field.
 */
function validateOidcDiscovery(doc: Partial<OidcDiscovery> | null, issuer: string): OidcDiscovery {
	let issuerOrigin: string;
	try {
		issuerOrigin = new URL(issuer).origin;
	} catch {
		throw new Error(`OIDC discovery rejected: configured issuer "${issuer}" is not a URL`);
	}
	if (!doc || typeof doc !== 'object') throw new Error('OIDC discovery rejected: not an object');
	if (typeof doc.issuer !== 'string' || trimSlash(doc.issuer) !== trimSlash(issuer)) {
		throw new Error(
			`OIDC discovery rejected: issuer "${String(doc.issuer)}" differs from configured "${issuer}"`
		);
	}
	for (const field of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint'] as const) {
		const value = doc[field];
		let u: URL;
		try {
			u = new URL(String(value));
		} catch {
			throw new Error(`OIDC discovery rejected: ${field} is not a URL`);
		}
		if (typeof value !== 'string' || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
			throw new Error(`OIDC discovery rejected: ${field} is not an http(s) URL`);
		}
		if (u.origin !== issuerOrigin) {
			throw new Error(
				`OIDC discovery rejected: ${field} origin ${u.origin} differs from issuer origin ${issuerOrigin}`
			);
		}
	}
	return doc as OidcDiscovery;
}

/**
 * Fetch, validate and cache the OIDC discovery document from the given internal base.
 * Fails closed: a document that does not match the configured issuer is logged, thrown
 * and not cached.
 */
export async function getOidcDiscovery(
	internalBase: string,
	issuer: string
): Promise<OidcDiscovery> {
	const key = `${internalBase}\n${issuer}`;
	const cached = _oidcDiscovery.get(key);
	if (cached) return cached;
	const resp = await fetch(`${trimSlash(internalBase)}/.well-known/openid-configuration`, {
		signal: AbortSignal.timeout(10_000)
	});
	if (!resp.ok) {
		throw new Error(`OIDC discovery failed: ${resp.status} ${resp.statusText}`);
	}
	let doc: OidcDiscovery;
	try {
		doc = validateOidcDiscovery((await resp.json()) as Partial<OidcDiscovery>, issuer);
	} catch (err) {
		logger.error('OIDC discovery document refused', {
			internalBase,
			issuer,
			error: err instanceof Error ? err.message : String(err)
		});
		throw err;
	}
	_oidcDiscovery.set(key, doc);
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
