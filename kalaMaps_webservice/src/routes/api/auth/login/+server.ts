import { json } from '@sveltejs/kit';
import { verifyCredentials } from '$lib/server/auth';
import type { RequestEvent } from '@sveltejs/kit';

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
    
    // Set the raw cookie value from Traccar
    if (result.cookies) {
      // Extract just the cookie value without attributes
      const cookieValue = result.cookies.split(';')[0].split('=')[1];
      cookies.set('JSESSIONID', cookieValue, {
        path: '/',
        httpOnly: true,
        secure: false, // Set to false for development
        sameSite: 'lax'
      });
    }
    
    // Return user data without sensitive information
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