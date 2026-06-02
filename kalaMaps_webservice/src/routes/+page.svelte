<script lang="ts">
	import type { PageData } from './$types';
	import { onMount } from 'svelte';

	// OIDC configuration is required - no defaults provided
	// Missing OIDC config should cause a configuration error
	export let data: PageData;

	// Note: Logged-in user redirect is handled server-side in +page.server.ts
	// because traccar_token is an httpOnly cookie and cannot be read by JavaScript

	let errorMessage = '';

	onMount(() => {
		// Check for error message in URL parameter
		const urlParams = new URLSearchParams(window.location.search);
		const error = urlParams.get('error');
		if (error) {
			errorMessage = error;
			// Clean up URL without reloading page
			window.history.replaceState({}, '', '/');
		}
	});

	function handleOidcLogin() {
		// Get redirect parameter from URL if present
		const urlParams = new URLSearchParams(window.location.search);
		const redirectPath = urlParams.get('redirect');

		// Pass redirect to OIDC endpoint
		const oidcUrl = redirectPath
			? `/auth/oidc?redirect=${encodeURIComponent(redirectPath)}`
			: '/auth/oidc';
		window.location.href = oidcUrl;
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

		{#if errorMessage}
			<div class="error-banner">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					width="20"
					height="20"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<circle cx="12" cy="12" r="10" />
					<line x1="12" y1="8" x2="12" y2="12" />
					<line x1="12" y1="16" x2="12.01" y2="16" />
				</svg>
				<span>{errorMessage}</span>
			</div>
		{/if}

		{#if !data?.oidcEnabled || !data?.oidcAuthUrl || !data?.oidcClientId}
			<p class="error-message">
				OIDC authentication is not properly configured. Please check your environment variables.
			</p>
		{:else}
			<button class="oidc-button" on:click={handleOidcLogin} type="button">
				<svg
					xmlns="http://www.w3.org/2000/svg"
					width="20"
					height="20"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
					<polyline points="10 17 15 12 10 7" />
					<line x1="15" y1="12" x2="3" y2="12" />
				</svg>
				Sign in with Traccar
			</button>
		{/if}
		<div class="footer">
			&copy; {new Date().getFullYear()} KalaMaps &middot; {data.version}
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
		box-shadow: 0 2px 6px rgba(0, 0, 0, 0.15);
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

	.oidc-button {
		width: 100%;
		padding: 0.75rem;
		background: #4caf50;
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

	.error-banner {
		width: 100%;
		padding: 0.75rem;
		background: #fee;
		border: 1px solid #fcc;
		border-radius: 6px;
		color: #c33;
		font-size: 0.875rem;
		margin-bottom: 1rem;
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		text-align: left;
	}

	.error-banner svg {
		flex-shrink: 0;
		margin-top: 0.125rem;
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
