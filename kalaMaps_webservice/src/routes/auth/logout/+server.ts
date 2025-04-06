import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleLogoutEndpoint } from '$lib/server/auth';

export const POST: RequestHandler = async (event) => {
  try {
    const result = await handleLogoutEndpoint(event);
    return json(result);
  } catch (error) {
    console.error('Logout endpoint error:', error);
    return json({ success: false }, { status: 500 });
  }
}; 