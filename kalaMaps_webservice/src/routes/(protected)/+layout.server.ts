import type { RequestEvent } from '@sveltejs/kit';
import { verifySession, extractJSessionId } from '$lib/server/auth';
import { redirect } from '@sveltejs/kit';

export const load = async (event: RequestEvent) => {
  console.log('Protected layout load - Path:', event.url.pathname);
  
  // Always verify session for protected routes
  const rawSessionCookie = event.cookies.get('JSESSIONID') || null;
  console.log('Protected layout - Raw cookie from event.cookies.get:', rawSessionCookie);
  
  const sessionId = extractJSessionId(rawSessionCookie);
  console.log('Protected layout - Extracted Session ID for verification:', sessionId);
  
  // Log all cookies for debugging
  console.log('Protected layout - All cookies from event.cookies.getAll:', event.cookies.getAll());
  
  const result = await verifySession(sessionId);

  if (!result.success) {
    console.log('Protected layout - Session verification failed, redirecting to root');
    throw redirect(303, '/');
  }
  
  console.log('Protected layout - Session verified successfully');

  return {
    user: result.data
  };
}; 