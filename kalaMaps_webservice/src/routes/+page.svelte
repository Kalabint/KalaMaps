<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  
  let username = '';
  let password = '';
  let error = '';
  let loading = false;
  
  // Check session on page load
  onMount(async () => {
    try {
      const response = await fetch('/auth/session', {
        method: 'GET',
        credentials: 'include'
      });
      
      if (response.ok) {
        const data = await response.json();
        if (data.valid) {
          goto('/map', { replaceState: true });
        }
      }
    } catch (e) {
      console.error('Session check error:', e);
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
    <form on:submit|preventDefault={handleSubmit}>
      <div class="form-group">
        <label for="username">Username</label>
        <input
          type="text"
          id="username"
          name="username"
          bind:value={username}
          placeholder="Enter your username"
          required
        />
      </div>
      <div class="form-group">
        <label for="password">Password</label>
        <input
          type="password"
          id="password"
          name="password"
          bind:value={password}
          placeholder="Enter your password"
          required
        />
      </div>
      <button type="submit" disabled={loading}>
        {loading ? 'Logging in...' : 'Login'}
      </button>
      {#if error}
        <div class="error-message">{error}</div>
      {/if}
    </form>
    <div class="footer">
      &copy; {new Date().getFullYear()} KalaMaps. All rights reserved.
    </div>
  </div>
</div>

<style>
  /* CSS Reset and root styles */
  :global(html), :global(body) {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .login-page {
    margin: 0;
    padding: 0;
    font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
    background-image: url('/images/bg.webp');
    background-size: cover;
    background-position: center;
    background-repeat: no-repeat;
    height: 100vh;
    width: 100vw;
    display: flex;
    justify-content: center;
    align-items: center;
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
  }
  
  .login-container {
    background-color: rgba(255, 255, 255, 0.9);
    border-radius: 8px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.2);
    padding: 40px;
    width: 100%;
    max-width: 400px;
    text-align: center;
  }
  
  .logo {
    margin-bottom: 30px;
  }
  
  .logo img {
    max-width: 200px;
    height: auto;
  }
  
  h1 {
    color: #333;
    margin-bottom: 30px;
    font-size: 24px;
  }
  
  .form-group {
    margin-bottom: 20px;
    text-align: left;
  }
  
  label {
    display: block;
    margin-bottom: 8px;
    color: #555;
    font-weight: 500;
  }
  
  input {
    width: 100%;
    padding: 12px;
    border: 1px solid #ddd;
    border-radius: 4px;
    font-size: 16px;
    box-sizing: border-box;
    transition: border-color 0.3s;
  }
  
  input:focus {
    border-color: #4a90e2;
    outline: none;
  }
  
  button {
    background-color: #4a90e2;
    color: white;
    border: none;
    border-radius: 4px;
    padding: 12px 20px;
    font-size: 16px;
    cursor: pointer;
    width: 100%;
    transition: background-color 0.3s;
  }
  
  button:hover:not(:disabled) {
    background-color: #357abd;
  }
  
  button:disabled {
    background-color: #a0c3e8;
    cursor: not-allowed;
  }
  
  .error-message {
    color: #e74c3c;
    margin-top: 15px;
    font-size: 14px;
    min-height: 20px;
  }
  
  .footer {
    margin-top: 30px;
    font-size: 14px;
    color: #777;
  }
</style> 