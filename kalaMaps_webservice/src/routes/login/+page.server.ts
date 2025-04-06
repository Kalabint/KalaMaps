import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { verifySession } from '$lib/server/auth';

export const load: PageServerLoad = async ({ cookies }) => {
  const sessionId = cookies.get('JSESSIONID') || null;
  
  if (sessionId) {
    const sessionValid = await verifySession(sessionId);
    if (sessionValid.success) {
      // If user is already logged in, redirect to map
      throw redirect(303, '/map');
    }
  }
  
  return {};
}; 