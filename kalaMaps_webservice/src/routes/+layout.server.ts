import type { RequestEvent } from '@sveltejs/kit';
import { verifySession } from '$lib/server/auth';
import { redirect } from '@sveltejs/kit';
import { traccarConfig } from '$lib/config';

export const load = async (event: RequestEvent) => {
  const { fetch } = event;
  console.log('Root layout load - Path:', event.url.pathname);
  
  // Skip auth checks for specific public routes and the session check API route
  if (event.url.pathname === '/' || 
      event.url.pathname === '/auth/login' || 
      event.url.pathname === '/api/session' ||
      event.url.pathname === '/auth/logout' ||
      event.url.pathname === '/terms' ||
      event.url.pathname === '/privacy') {
    return {};
  }
  
  // Skip auth for protected routes (they handle their own auth) !!! Commented out for security reasons
  //if (event.url.pathname.startsWith('/(protected)')) {
  //  return {};
  //}

  // For all other routes, verify session
  const sessionId = event.cookies.get(traccarConfig.sessionCookie) || null;
  const result = await verifySession(sessionId, fetch);

  if (!result.success) {
    throw redirect(303, '/');
  }

  return {
    user: result.data
  };
}; 