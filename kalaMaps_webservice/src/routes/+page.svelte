<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { isLostSubmit, LOST_SUBMIT_MESSAGE } from '$lib/utils/forms';
	import { page } from '$app/stores';
	import { onMount } from 'svelte';

	export let data: PageData;
	export let form: ActionData;

	// Note: Logged-in user redirect is handled server-side in +page.server.ts
	// because session cookies are httpOnly and cannot be read by JavaScript

	let errorMessage = '';
	let loggingIn = false;

	// Shared use:enhance callback for the three auth forms (setup/register/login).
	const trackSubmit: SubmitFunction = () => {
		loggingIn = true;
		if (errorMessage === LOST_SUBMIT_MESSAGE) errorMessage = '';
		return async ({ result, update }) => {
			loggingIn = false;
			// A lost post stays on this page with what was typed; signing in twice is harmless.
			if (isLostSubmit(result)) errorMessage = LOST_SUBMIT_MESSAGE;
			else await update();
		};
	};
	let registering = false;

	$: oidcAvailable =
		!data.needsSetup && !!data.oidcEnabled && !!data.oidcAuthUrl && !!data.oidcClientId;
	// Nothing on this page can log anyone in: no account holds a usable password,
	// self-registration is off, and Traccar OIDC is disabled or unreachable.
	$: noLoginMethod =
		!data.needsSetup && !data.localLoginAvailable && !data.registrationEnabled && !oidcAvailable;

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
			<img src="/images/logo.svg?v=4" alt="KalaMaps Logo" />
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

		{#if data.needsSetup}
			<p class="setup-note">No accounts exist yet — create the admin account to get started.</p>
			<form class="login-form" method="POST" action="?/setup" use:enhance={trackSubmit}>
				<input
					name="username"
					type="text"
					placeholder="Username"
					autocomplete="username"
					required
				/>
				<input
					name="password"
					type="password"
					placeholder="Password (min 8 chars)"
					autocomplete="new-password"
					required
				/>
				<input
					name="confirm"
					type="password"
					placeholder="Confirm password"
					autocomplete="new-password"
					required
				/>
				{#if form?.setupError}
					<p class="error-message">{form.setupError}</p>
				{/if}
				<button class="login-button" type="submit" disabled={loggingIn}>
					{loggingIn ? 'Creating…' : 'Create admin account'}
				</button>
			</form>
		{:else if registering}
			<form class="login-form" method="POST" action="?/register" use:enhance={trackSubmit}>
				<input
					name="username"
					type="text"
					placeholder="Username"
					autocomplete="username"
					required
				/>
				<input
					name="password"
					type="password"
					placeholder="Password (min 8 chars)"
					autocomplete="new-password"
					required
				/>
				<input
					name="confirm"
					type="password"
					placeholder="Confirm password"
					autocomplete="new-password"
					required
				/>
				{#if form?.registerError}
					<p class="error-message">{form.registerError}</p>
				{/if}
				<button class="login-button" type="submit" disabled={loggingIn}>
					{loggingIn ? 'Creating…' : 'Create account'}
				</button>
				<button class="text-button" type="button" on:click={() => (registering = false)}>
					Back to sign in
				</button>
			</form>
		{:else if data.localLoginAvailable}
			<form class="login-form" method="POST" action="?/login" use:enhance={trackSubmit}>
				<input type="hidden" name="redirect" value={$page.url.searchParams.get('redirect') ?? ''} />
				<input
					name="username"
					type="text"
					placeholder="Username"
					autocomplete="username"
					required
				/>
				<input
					name="password"
					type="password"
					placeholder="Password"
					autocomplete="current-password"
					required
				/>
				{#if form?.loginError}
					<p class="error-message">{form.loginError}</p>
				{/if}
				<button class="login-button" type="submit" disabled={loggingIn}>
					{loggingIn ? 'Signing in…' : 'Sign in'}
				</button>
				{#if data.registrationEnabled}
					<button class="text-button" type="button" on:click={() => (registering = true)}>
						Create an account
					</button>
				{/if}
			</form>
		{:else if data.registrationEnabled}
			<p class="setup-note">
				No account can sign in with a password yet — create one to get started.
			</p>
			<button class="login-button" type="button" on:click={() => (registering = true)}>
				Create an account
			</button>
		{/if}

		{#if noLoginMethod}
			<p class="setup-note">
				No login method is available: no account holds a usable password, self-registration is off,
				and Traccar sign-in is disabled or unreachable. Restoring access takes a database-side
				change — re-enable an account, or set a password on one.
			</p>
		{/if}

		{#if oidcAvailable}
			{#if data.localLoginAvailable || data.registrationEnabled}
				<div class="divider"><span>or</span></div>
			{/if}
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
	}

	.logo img {
		width: 100%;
		height: 100%;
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

	.login-form {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	.login-form input {
		width: 100%;
		padding: 0.75rem;
		border: 1px solid #ddd;
		border-radius: 6px;
		font-size: 0.9375rem;
		box-sizing: border-box;
		/* the app shell is dark (body color #eee) - the white card must not inherit it */
		color: #333;
		background: #fff;
	}

	.login-button {
		width: 100%;
		padding: 0.75rem;
		background: var(--km-accent);
		color: white;
		border: none;
		border-radius: 6px;
		font-size: 0.9375rem;
		cursor: pointer;
		transition: background 0.2s;
	}

	.login-button:hover {
		background: var(--km-accent-hover);
	}

	.login-button:disabled {
		background: color-mix(in srgb, var(--km-accent) 45%, white);
		cursor: default;
	}

	.text-button {
		background: none;
		border: none;
		color: var(--km-accent);
		font-size: 0.8125rem;
		cursor: pointer;
		padding: 0;
	}

	.text-button:hover {
		text-decoration: underline;
	}

	.setup-note {
		font-size: 0.875rem;
		color: #666;
		margin: 0 0 1rem;
	}

	.divider {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		color: #999;
		font-size: 0.8125rem;
		margin: 1rem 0;
	}

	.divider::before,
	.divider::after {
		content: '';
		flex: 1;
		border-top: 1px solid #e0e0e0;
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
