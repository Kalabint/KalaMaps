<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import type { PageData } from './$types';

	export let data: PageData = {
		oidcEnabled: false,
		oidcAuthUrl: '',
		oidcClientId: '',
		oidcRedirectUri: ''
	};

	let username = '';
	let password = '';
	let error = '';
	let loading = false;

	// Check session on page load
	onMount(async () => {
		console.log('[+page.svelte onMount] Starting session check...');
		
		// Check for redirect parameter in URL
		const urlParams = new URLSearchParams(window.location.search);
		const redirectPath = urlParams.get('redirect');
		
		try {
			const response = await fetch('/api/session', {
				method: 'GET'
			});

			const contentType = response.headers.get('content-type');
			console.log('[+page.svelte onMount] Received response:', {
				status: response.status,
				ok: response.ok,
				contentType: contentType,
				redirectPath: redirectPath
			});

			// Check Content-Type BEFORE parsing JSON
			if (response.ok && contentType && contentType.includes('application/json')) {
				const responseData = await response.json();
				console.log('[+page.svelte onMount] Parsed JSON data:', responseData);
				if (responseData && responseData.valid) {
					// If there's a redirect parameter, go there; otherwise go to /map
					const destination = redirectPath || '/map';
					console.log('[+page.svelte onMount] Session is valid, redirecting to:', destination);
					goto(destination, { replaceState: true });
				} else {
					console.log(
						'[+page.svelte onMount] Session check returned JSON but data was invalid or missing validity flag.'
					);
				}
			} else {
				console.log(
					'[+page.svelte onMount] No valid session found (response not OK or not JSON). User needs to login.'
				);
			}
		} catch (e) {
			console.error('[+page.svelte onMount] Session check fetch error:', e);
		}
	});

	function handleOidcLogin() {
		if (!data?.oidcAuthUrl || !data?.oidcClientId || !data?.oidcRedirectUri) {
			console.error('OIDC configuration is missing');
			error = 'OIDC is not properly configured';
			return;
		}
		
		const state = Math.random().toString(36).substring(7);
		const scope = 'openid profile email';
		
		const authUrl = new URL(data.oidcAuthUrl);
		authUrl.searchParams.set('client_id', data.oidcClientId);
		authUrl.searchParams.set('redirect_uri', data.oidcRedirectUri);
		authUrl.searchParams.set('response_type', 'code');
		authUrl.searchParams.set('scope', scope);
		authUrl.searchParams.set('state', state);
		
		window.location.href = authUrl.toString();
	}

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

			const responseData = await response.json();

			if (!responseData.success) {
				error = responseData.message;
				return;
			}

			// On successful login, check for redirect parameter
			const urlParams = new URLSearchParams(window.location.search);
			const redirectPath = urlParams.get('redirect');
			const destination = redirectPath || '/map';
			goto(destination, { replaceState: true });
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
			<img src="/images/logo.svg" alt="KalaMaps Logo" />
		</div>
		<h1>Welcome to KalaMaps</h1>
		<p class="subtitle">Mapping your Adventure, one Track at a Time!</p>

		{#if data?.oidcEnabled}
			<button class="oidc-button" on:click={handleOidcLogin} type="button">
				<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
					<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>
					<polyline points="10 17 15 12 10 7"/>
					<line x1="15" y1="12" x2="3" y2="12"/>
				</svg>
				Sign in with Traccar
			</button>
			<div class="divider">
				<span>or</span>
			</div>
		{/if}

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
	:global(html),
	:global(body) {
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

	.oidc-button {
		width: 100%;
		padding: 0.75rem;
		background: #4CAF50;
		color: white;
		border: none;
		border-radius: 6px;
		font-size: 0.9375rem;
		cursor: pointer;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		transition: background 0.2s;
	}

	.oidc-button:hover {
		background: #45a049;
	}

	.divider {
		display: flex;
		align-items: center;
		text-align: center;
		margin: 1rem 0;
		color: #999;
		font-size: 0.875rem;
	}

	.divider::before,
	.divider::after {
		content: '';
		flex: 1;
		border-bottom: 1px solid #e1e1e1;
	}

	.divider span {
		padding: 0 0.75rem;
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
