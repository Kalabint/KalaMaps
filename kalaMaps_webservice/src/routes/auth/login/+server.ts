import { json, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { handleLoginEndpoint } from '$lib/server/auth';

export const POST: RequestHandler = async (event) => {
  try {
    const result = await handleLoginEndpoint(event);
    
    // If login was successful and we have a redirect URL, redirect the user
    if (result.success && result.redirect) {
      console.log('Login successful, redirecting to:', result.redirect);
      // Use the redirect function directly instead of throwing it
      return new Response(null, {
        status: 303,
        headers: { Location: result.redirect }
      });
    }
    
    return json(result, { status: result.success ? 200 : 401 });
  } catch (error) {
    // If it's a redirect error, rethrow it
    if (error instanceof Response && error.status === 303) {
      throw error;
    }
    
    console.error('Login endpoint error:', error);
    return json({ 
      success: false, 
      message: 'Server error during login' 
    }, { status: 500 });
  }
}; 