import { redirect } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import type { AuthResponse } from '$lib/types';

const TRACCAR_API_URL = 'https://trc.example.com/api';

export function extractJSessionId(cookieHeaderValue: string | null): string | null {
  if (!cookieHeaderValue) return null;
  
  // Decode potentially URL-encoded value
  const decodedValue = decodeURIComponent(cookieHeaderValue);
  console.log('[extractJSessionId] Input (decoded): ', decodedValue);
  
  // Pattern 1: Looks like a full Set-Cookie header string (e.g., from login response)
  // JSESSIONID=value; Path=... 
  let match = decodedValue.match(/^JSESSIONID=([^;]+)/);
  if (match) {
    console.log('[extractJSessionId] Matched Set-Cookie pattern. Value:', match[1]);
    return match[1]; // Return only the value part
  }

  // Pattern 2: Looks like the corrupted cookie value from the browser
  // JSESSIONID=JSESSIONID=value; Path=...
  match = decodedValue.match(/^JSESSIONID=JSESSIONID=([^;]+)/);
   if (match) {
    console.log('[extractJSessionId] Matched corrupted pattern. Value:', match[1]);
    return match[1]; // Return only the value part
  }

  // Pattern 3: Might be just the raw session ID value itself
  // Check if it looks like a session ID (no ';', not empty)
  if (!decodedValue.includes(';') && decodedValue.trim() !== '') {
     console.log('[extractJSessionId] Assuming raw session ID value:', decodedValue);
     return decodedValue;
  }
  
  console.warn('[extractJSessionId] Failed to extract session ID from:', decodedValue);
  return null;
}

/**
 * Verifies user credentials against Traccar API
 */
export async function verifyCredentials(username: string, password: string): Promise<AuthResponse> {
  try {
    const response = await fetch(`${TRACCAR_API_URL}/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `email=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
    });
    
    if (!response.ok) {
      console.warn(`Authentication failed for user ${username}: ${response.status} ${response.statusText}`);
      return { success: false, message: 'Authentication failed' };
    }
    
    const data = await response.json();
    const setCookie = response.headers.get('set-cookie');
    
    if (!setCookie) {
      console.error('No Set-Cookie header found in response');
      return { success: false, message: 'Authentication failed - no session cookie' };
    }
    
    console.info(`Authentication successful for user ${username}`);
    return { 
      success: true, 
      data,
      cookies: setCookie,
      message: 'Authentication successful'
    };
  } catch (error) {
    console.error('Error verifying credentials:', error);
    return { success: false, message: 'Server error during authentication' };
  }
}

/**
 * Verifies if a session is valid by checking with Traccar API
 */
export async function verifySession(sessionId: string | null): Promise<AuthResponse> {
  if (!sessionId) {
    console.warn('Session verification failed: No session ID provided');
    return { 
      success: false,
      message: 'No session ID provided'
    };
  }

  try {
    const cleanSessionId = extractJSessionId(sessionId) || sessionId;
    if (!cleanSessionId) {
       console.warn('Session verification failed: Could not extract clean session ID');
       return { success: false, message: 'Invalid session ID format' };
    }
    console.log('Verifying session with clean ID:', cleanSessionId);
    console.log('Making request to:', `${TRACCAR_API_URL}/session`);
    console.log('With cookie header:', `JSESSIONID=${cleanSessionId}`);
    
    const response = await fetch(`${TRACCAR_API_URL}/session`, {
      method: 'GET',
      headers: {
        'Cookie': `JSESSIONID=${cleanSessionId}`
      },
      credentials: 'include'
    });

    if (!response.ok) {
      console.warn(`Session verification failed: ${response.status} ${response.statusText}`);
      console.log('Response headers:', Object.fromEntries(response.headers.entries()));
      try {
        const errorData = await response.json();
        console.log('Error response:', errorData);
      } catch (e) { /* ignore */ }
      return { success: false, message: `Session verification failed: ${response.status} ${response.statusText}` };
    }

    const data = await response.json();
    console.log('User data:', data);
    console.info('Session verification successful');
    return { success: true, data, message: 'Session valid' };
  } catch (error) {
    console.error('Session verification error:', error);
    return { 
      success: false,
      message: 'Server error during verification'
    };
  }
}

// Simple function to check if user is authenticated
export async function checkAuth(event: RequestEvent) {
  const rawSessionCookie = event.cookies.get('JSESSIONID') || null;
  if (!rawSessionCookie) {
    console.warn('No session ID found in cookies, redirecting to root');
    throw redirect(303, '/');
  }

  const cleanSessionId = extractJSessionId(rawSessionCookie);
  if (!cleanSessionId) {
     console.warn('checkAuth failed: Could not extract clean session ID');
     throw redirect(303, '/');
  }
  console.log('Checking auth with session ID from cookies:', cleanSessionId);
  console.log('Making request to:', `${TRACCAR_API_URL}/session`);
  console.log('With cookie header:', `JSESSIONID=${cleanSessionId}`);
  
  const response = await fetch(`${TRACCAR_API_URL}/session`, {
    method: 'GET',
    headers: {
      'Cookie': `JSESSIONID=${cleanSessionId}`
    },
    credentials: 'include'
  });

  if (!response.ok) {
    console.warn(`Session verification failed: ${response.status} ${response.statusText}, redirecting to root`);
    try {
      const errorData = await response.json();
      console.log('Error response:', errorData);
    } catch (e) { /* ignore */ }
    throw redirect(303, '/');
  }

  return await response.json();
}

/**
 * Handles user login and returns session data
 */
export async function login(username: string, password: string): Promise<AuthResponse> {
  try {
    const response = await fetch(`${TRACCAR_API_URL}/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `email=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
    });

    if (!response.ok) {
      console.warn(`Login failed for user ${username}: ${response.status} ${response.statusText}`);
      return { 
        success: false, 
        message: 'Invalid credentials' 
      };
    }

    const data = await response.json();
    const setCookie = response.headers.get('set-cookie');
    
    if (!setCookie) {
      console.error('No Set-Cookie header found in response');
      return { 
        success: false, 
        message: 'No session cookie received' 
      };
    }

    const sessionId = extractJSessionId(setCookie);
    if (!sessionId) {
      console.error('Failed to extract JSESSIONID from Set-Cookie header');
      return {
        success: false,
        message: 'Failed to extract session ID'
      };
    }

    console.info(`Login successful for user ${username}`);
    return { 
      success: true, 
      data,
      cookies: setCookie,
      message: 'Login successful'
    };
  } catch (error) {
    console.error('Login error:', error);
    return { 
      success: false, 
      message: 'Server error during login' 
    };
  }
}

/**
 * Handles user logout
 */
export async function logout(sessionId: string | null): Promise<AuthResponse> {
  if (!sessionId) {
    return { 
      success: false,
      message: 'No session ID provided'
    };
  }

  try {
    await fetch(`${TRACCAR_API_URL}/session`, {
      method: 'DELETE',
      headers: {
        'Cookie': `JSESSIONID=${sessionId}`
      }
    });
    return { 
      success: true,
      message: 'Logout successful'
    };
  } catch (error) {
    console.error('Logout error:', error);
    return { 
      success: false,
      message: 'Server error during logout'
    };
  }
}

/**
 * Handles login endpoint
 * Use this in /auth/login/+server.ts
 */
export async function handleLoginEndpoint(event: RequestEvent) {
  const data = await event.request.json();
  const { username, password } = data;

  if (!username || !password) {
    return {
      success: false,
      message: 'Username and password are required'
    };
  }

  const result = await login(username, password);
  if (result.success && result.cookies) {
    const sessionId = extractJSessionId(result.cookies);
    if (!sessionId) {
       console.error('Failed to extract session ID from Traccar Set-Cookie header:', result.cookies);
       return { success: false, message: 'Failed to extract session ID from login response' };
    }
    
    console.log('>>> Value PASSED to event.cookies.set:', sessionId);
    event.cookies.set('JSESSIONID', sessionId, {
       path: '/',
       httpOnly: true,
       secure: true,
       sameSite: 'none',
       maxAge: 60 * 60 * 24 * 7 // 1 week
     });
    
    const verifyResult = await verifySession(sessionId);
    if (!verifyResult.success) {
      console.error('Session verification failed after login:', verifyResult.message);
      return {
        success: false,
        message: 'Login successful but session verification failed'
      };
    }
    
    console.log('Session verified successfully after login');
    
    return {
      success: true,
      data: result.data,
      message: 'Login successful',
      redirect: '/map'
    };
  }

  return result;
}

/**
 * Handles logout endpoint
 * Use this in /auth/logout/+server.ts
 */
export async function handleLogoutEndpoint(event: RequestEvent) {
  const sessionId = event.cookies.get('JSESSIONID') || null;
  
  console.log('Logout endpoint: Attempting to logout session:', sessionId);
  
  let result: AuthResponse;
  if (sessionId) {
    const cleanSessionId = extractJSessionId(sessionId);
    result = await logout(cleanSessionId); // Call Traccar DELETE
  } else {
    result = { success: true, message: 'No active session cookie found to logout.' };
  }
  
  // Always clear the cookie on the client side
  console.log('Logout endpoint: Clearing JSESSIONID cookie.');
  event.cookies.set('JSESSIONID', '', {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'none', // Match the setting policy
    maxAge: 0 // Expire immediately
  });
  
  return result;
} 