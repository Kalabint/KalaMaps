import { json } from '@sveltejs/kit';
import { verifyCredentials, extractJSessionId } from '$lib/server/auth';
import type { RequestEvent } from '@sveltejs/kit';
import { traccarConfig } from '$lib/config';

export async function POST({ request, cookies }: RequestEvent) {
  try {
    const { username, password } = await request.json();
    
    // Check if credentials are provided
    if (!username || !password) {
      return json({ 
        success: false, 
        message: 'Username and password are required' 
      }, { status: 400 });
    }

    // Validate credential format
    if (typeof username !== 'string' || typeof password !== 'string') {
      return json({
        success: false,
        message: 'Invalid credential format - username and password must be strings'
      }, { status: 400 });
    }
    
    const result = await verifyCredentials(username, password);
    
    if (!result.success) {
      return json(result, { status: 401 });
    }
    
    // Use extractJSessionId to get the clean ID from the Set-Cookie header
    if (result.cookies) {
      const sessionId = extractJSessionId(result.cookies);
      
      if (!sessionId) {
        console.error('Login endpoint: Failed to extract session ID from Set-Cookie:', result.cookies);
        // Don't fail the login, but log the error. User might still have issues later.
        // Optionally, return an error here if a valid cookie is critical.
        return json({ 
          success: false, 
          message: 'Login succeeded but failed to process session cookie' 
        }, { status: 500 }); 
      }

      // Use config for cookie name
      cookies.set(traccarConfig.sessionCookie, sessionId, {
        path: '/',
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production', // Use secure in production
        sameSite: 'lax', // Lax is generally recommended over none
        maxAge: 60 * 60 * 24 * 7 // 1 week
      });
    } else {
      // This case should ideally be caught by verifyCredentials returning success: false
      console.error('Login endpoint: verifyCredentials succeeded but returned no cookie header.');
       return json({ 
          success: false, 
          message: 'Login succeeded but no session cookie received from Traccar' 
        }, { status: 500 });
    }
    
    // Return user data without sensitive information or cookie
    const userData = {
      id: result.data.id,
      name: result.data.name,
      email: result.data.email,
      role: result.data.role
    };
    
    return json({
      success: true,
      message: 'Authentication successful',
      user: userData
    });
  } catch (error) {
    console.error('Login error:', error);
    return json({ 
      success: false, 
      message: 'Server error during authentication' 
    }, { status: 500 });
  }
} 