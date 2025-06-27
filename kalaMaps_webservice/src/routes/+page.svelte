<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  
  let username = '';
  let password = '';
  let error = '';
  let loading = false;
  
  // Check session on page load
  onMount(async () => {
    console.log('[+page.svelte onMount] Starting session check...');
    try {
      const response = await fetch('/api/session', {
        method: 'GET',
      });

      const contentType = response.headers.get('content-type');
      console.log('[+page.svelte onMount] Received response:', {
        status: response.status,
        ok: response.ok,
        contentType: contentType
      });

      // Check Content-Type BEFORE parsing JSON
      if (response.ok && contentType && contentType.includes('application/json')) {
        const data = await response.json();
        console.log('[+page.svelte onMount] Parsed JSON data:', data);
        if (data && data.valid) {
          console.log('[+page.svelte onMount] Session is valid, redirecting to /map...');
          goto('/map', { replaceState: true });
        } else {
          console.log('[+page.svelte onMount] Session check returned JSON but data was invalid or missing validity flag.');
        }
      } else {
        console.log('[+page.svelte onMount] No valid session found (response not OK or not JSON). User needs to login.');
      }
    } catch (e) {
      console.error('[+page.svelte onMount] Session check fetch error:', e);
    }
  });
  
  async function handleSubmit() {
    loading = true;
    error = '';
    
    try {
      const response = await fetch('/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ username, password })
      });
      
      // For both redirects and JSON responses, try to get the response data
      if (response.redirected) {
        // If it's a redirect, use SvelteKit's goto
        goto(response.url);
        return;
      }
      
      const data = await response.json();
      
      if (!data.success) {
        error = data.message;
        return;
      }
      
      // On successful login, go to /map
      goto('/map', { replaceState: true });
    } catch (e) {
      error = 'An error occurred during login';
      console.error('Login error:', e);
    } finally {
      loading = false;
    }
  }
</script>

<svelte:head>
  <title>KalaMaps - Login</title>
</svelte:head>

<div class="login-page">
  <div class="login-container">
    <div class="logo">
      <img src="/images/logo.svg" alt="KalaMaps Logo">
    </div>
    <h1>Welcome to KalaMaps</h1>
    <p class="subtitle">Mapping your Adventure, one Track at a Time!</p>

    <form on:submit|preventDefault={handleSubmit}>
      <input
        type="text"
        id="username"
        name="username"
        bind:value={username}
        placeholder="Username"
        required
      />
      <input
        type="password"
        id="password"
        name="password"
        bind:value={password}
        placeholder="Password"
        required
      />
      <button type="submit" disabled={loading}>
        {loading ? 'Logging in...' : 'Login'}
      </button>
      {#if error}
        <div class="error-message">{error}</div>
      {/if}
    </form>
    <div class="footer">
      © {new Date().getFullYear()} KalaMaps · v3.0
    </div>
  </div>
</div>

<style>
  :global(html), :global(body) {
    margin: 0;
    padding: 0;
    height: 100%;
    width: 100%;
    overflow: hidden;
    position: fixed;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  }

  .login-page {
    height: 100%;
    width: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
    background-image: url('/images/bg.webp');
    background-size: cover;
    background-position: center;
    position: fixed;
    overflow: hidden;
  }

  .login-container {
    background: white;
    border-radius: 12px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.1);
    padding: 2.5rem;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    max-width: 400px;
    margin: 0 auto;
  }

  .logo {
    margin-bottom: 0.75rem;
    width: 96px;
    height: 96px;
    display: flex;
    justify-content: center;
    align-items: center;
    border-radius: 50%;
    background: linear-gradient(135deg, #e3f2fd 0%, #bbdefb 100%);
    box-shadow: 0 2px 6px rgba(0,0,0,0.15);
    overflow: hidden;
  }

  .logo img {
    width: 72px;
    height: 72px;
    object-fit: contain;
  }

  h1 {
    color: #333;
    font-size: 1.5rem;
    font-weight: 500;
    margin: 0.5rem 0 0.25rem;
  }

  .subtitle {
    color: #666;
    font-size: 0.875rem;
    margin: 0 0 1.5rem;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  input {
    width: 100%;
    padding: 0.75rem;
    border: 1px solid #e1e1e1;
    border-radius: 6px;
    font-size: 0.9375rem;
    box-sizing: border-box;
  }

  input::placeholder {
    color: #999;
  }

  button {
    width: 100%;
    padding: 0.75rem;
    background: #2196f3;
    color: white;
    border: none;
    border-radius: 6px;
    font-size: 0.9375rem;
    cursor: pointer;
    margin-top: 0.25rem;
  }

  button:disabled {
    background: #ccc;
  }

  .error-message {
    color: #e74c3c;
    font-size: 0.875rem;
    margin-top: 0.75rem;
  }

  .footer {
    margin-top: 2rem;
    color: #666;
    font-size: 0.75rem;
  }

  @media (max-width: 480px) {
    .login-container {
      margin: 1rem;
      border-radius: 8px;
    }
  }
</style> 