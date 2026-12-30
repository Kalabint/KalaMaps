<!--
  Error page for the app (the (protected) group and the root). The public share
  viewer keeps its own (tripshare/[token]/+error.svelte), which is nearer to it.
  Anyone who reaches a protected page is signed in (hooks.server.ts redirects the
  others), so the way back is the map; only a 401 sends to the login page.
  A lost connection (hooks.client.ts) has its own face, which retries by itself.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { startReconnect } from '$lib/utils/reconnect';

	const signIn = $derived(page.status === 401);
	const lost = $derived(page.error?.connectionLost === true);
	// the address of the navigation that failed, query included
	const target = $derived(page.url.href);

	let reconnect: ReturnType<typeof startReconnect> | undefined;
	$effect(() => {
		if (!lost) return;
		reconnect = startReconnect(target);
		return reconnect.stop;
	});
</script>

<svelte:head>
	<title>KalaMaps - {lost ? 'No connection' : page.status}</title>
</svelte:head>

<div class="error-page">
	<div class="error-card">
		<img class="logo" src="/images/logo.svg?v=4" alt="KalaMaps" />
		{#if lost}
			<h1>No connection</h1>
			<p>Trying again by itself.</p>
			<button type="button" class="action" onclick={() => reconnect?.retry()}>Try again</button>
		{:else}
			<h1>{page.status}</h1>
			{#if page.error?.message}<p>{page.error.message}</p>{/if}
			<a class="action" href={signIn ? '/' : '/map'}>{signIn ? 'Sign in' : 'Back to the map'}</a>
		{/if}
	</div>
</div>

<style>
	.error-page {
		position: fixed;
		inset: 0;
		display: flex;
		justify-content: center;
		align-items: center;
		padding: 16px;
		box-sizing: border-box;
		overflow: auto;
		background: var(--km-bg);
		color: var(--km-text);
		font-family:
			-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans',
			'Helvetica Neue', sans-serif;
	}
	.error-card {
		width: 100%;
		max-width: 380px;
		padding: 32px 24px;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: 12px;
	}
	.logo {
		width: 64px;
		height: 64px;
		margin-bottom: 8px;
	}
	h1 {
		margin: 0;
		font-size: 28px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	p {
		margin: 6px 0 0;
		color: var(--km-text-muted);
		font-size: 15px;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.action {
		margin-top: 24px;
		padding: 10px 20px;
		border: 0;
		cursor: pointer;
		font-family: inherit;
		border-radius: 6px;
		background: var(--km-cta);
		color: var(--km-on-accent);
		font-size: 15px;
		text-decoration: none;
		transition: background 0.2s;
	}
	.action:hover {
		background: var(--km-cta-hover);
	}
</style>
