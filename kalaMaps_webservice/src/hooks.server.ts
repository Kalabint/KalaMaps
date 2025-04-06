import { verifySession } from '$lib/server/auth';
import type { Handle } from '@sveltejs/kit';

export const handle: Handle = async ({ event, resolve }) => {
  // Public routes that don't need auth
  const publicRoutes = ['/', '/auth/login'];
  if (publicRoutes.includes(event.url.pathname)) {
    return resolve(event);
  }

  // Get session cookie
  const sessionId = event.cookies.get('JSESSIONID');
  if (!sessionId) {
    console.log('No session cookie found, redirecting to root');
    return new Response('Redirect', {
      status: 303,
      headers: { Location: '/' }
    });
  }

  // Log all cookies for debugging
  console.log('All cookies:', event.cookies.getAll());

  // Verify session
  try {
    console.log('Verifying session in hooks.server.ts with ID:', sessionId);
    const result = await verifySession(sessionId);
    if (!result.success) {
      console.log('Session verification failed, redirecting to root');
      return new Response('Redirect', {
        status: 303,
        headers: { Location: '/' }
      });
    }

    // Add user data to event.locals
    event.locals = { user: result.data };
    console.log('Session verified successfully in hooks.server.ts');
  } catch (error) {
    console.error('Error verifying session:', error);
    return new Response('Redirect', {
      status: 303,
      headers: { Location: '/' }
    });
  }

  return resolve(event);
}; 