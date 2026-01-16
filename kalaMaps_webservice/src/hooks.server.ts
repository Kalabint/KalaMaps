import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { traccarConfig, oidcConfig } from '$lib/config';
import { logger } from '$lib/logger';

/**
 * Consolidated OIDC-only authentication middleware
 * - All authentication goes through Traccar OIDC
 * - Single source of truth for user identity
 * - User data stored in event.locals for all routes
 */

// Public routes that don't require authentication
const PUBLIC_ROUTES = ['/', '/auth/callback', '/auth/logout', '/auth/oidc', '/api/health'];

function isPublicRoute(pathname: string): boolean {
// Exact match for root, or starts with other public routes (with trailing slash check)
if (pathname === '/') return true;
return PUBLIC_ROUTES.slice(1).some(route => pathname === route || pathname.startsWith(route + '/'));
}

export const handle: Handle = async ({ event, resolve }) => {
const { url, cookies, fetch: serverFetch } = event;

// Skip auth for public routes
if (isPublicRoute(url.pathname)) {
return resolve(event);
}

// Check for OIDC token (only authentication method)
const traccarToken = cookies.get('traccar_token');

if (!traccarToken) {
logger.warn('No OIDC token found, redirecting to login', { path: url.pathname });
// Preserve full path and URL parameters when redirecting to login
const redirectUrl = url.search ? `/?redirect=${encodeURIComponent(url.pathname + url.search)}` : '/';
throw redirect(303, redirectUrl);
}

// Verify token with Traccar OIDC userinfo endpoint
try {
const response = await serverFetch(oidcConfig.userInfoUrl, {
headers: {
'Authorization': `Bearer ${traccarToken}`
}
});

if (!response.ok) {
logger.warn('OIDC token verification failed', { 
status: response.status,
path: url.pathname 
});
// Clear invalid token
cookies.delete('traccar_token', { path: '/' });
// Preserve full path and URL parameters when redirecting to login
const redirectUrl = url.search ? `/?redirect=${encodeURIComponent(url.pathname + url.search)}` : '/';
throw redirect(303, redirectUrl);
}

const userData = await response.json();

// Store user in event.locals for all routes to access
event.locals.user = userData;
event.locals.traccarToken = traccarToken;

logger.debug('User authenticated via OIDC', { 
userId: userData.sub,
name: userData.name,
path: url.pathname
});

} catch (err: any) {
if (err?.status >= 300 && err?.status < 400) {
throw err; // Re-throw redirects
}
logger.error('Auth middleware error', { error: err.message });
cookies.delete('traccar_token', { path: '/' });
// Preserve full path and URL parameters when redirecting to login
const redirectUrl = url.search ? `/?redirect=${encodeURIComponent(url.pathname + url.search)}` : '/';
throw redirect(303, redirectUrl);
}

return resolve(event);
};
