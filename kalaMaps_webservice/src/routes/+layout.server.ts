import type { RequestEvent } from '@sveltejs/kit';
import { verifySession } from '$lib/server/auth';
import { redirect } from '@sveltejs/kit';

export const load = async (event: RequestEvent) => {
  console.log('Root layout load - Path:', event.url.pathname);
  
  // Skip auth for public routes
  if (event.url.pathname === '/' || event.url.pathname === '/auth/login') {
    return {};
  }
  
  // Skip auth for protected routes (they handle their own auth)
  if (event.url.pathname.startsWith('/(protected)')) {
    return {};
  }

  // For all other routes, verify session
  const sessionId = event.cookies.get('JSESSIONID') || null;
  const result = await verifySession(sessionId);

  if (!result.success) {
    throw redirect(303, '/');
  }

  return {
    user: result.data
  };
}; 