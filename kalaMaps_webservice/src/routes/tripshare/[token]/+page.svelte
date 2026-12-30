<!-- Gate for the PUBLIC share viewer. A link with a secret shows only this form
     (dressed like +error.svelte) until the unlock cookie is set; the viewer, with
     its track polling and WebSocket, is not even mounted before that. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { isLostSubmit, LOST_SUBMIT_MESSAGE } from '$lib/utils/forms';
	import ShareViewer from './ShareViewer.svelte';
	import { showBackLink } from './backLink';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let lost = $state(false);

	// On the password form; the viewer places its own.
	$effect(() => {
		if (data.locked && data.back) return showBackLink(document.body);
	});
</script>

<svelte:head>
	{#if data.locked}
		<title>Trip-Share link · KalaMaps</title>
		<meta name="robots" content="noindex" />
	{/if}
</svelte:head>

{#if data.locked}
	<div class="gate-page">
		<div class="gate-container">
			<div class="logo">
				<img src="/images/logo.svg?v=4" alt="KalaMaps Logo" />
			</div>
			<h1>This link needs a password</h1>
			<p class="body">Enter the password you were given along with the link.</p>
			<form
				method="POST"
				action="?/unlock"
				use:enhance={() => {
					lost = false;
					return async ({ result, update }) => {
						if (isLostSubmit(result)) lost = true;
						else await update();
					};
				}}
			>
				<input
					type="password"
					name="secret"
					autocomplete="off"
					placeholder="Password"
					aria-label="Password"
					required
				/>
				{#if lost || form?.unlockError}
					<p class="err" role="alert">{lost ? LOST_SUBMIT_MESSAGE : form?.unlockError}</p>
				{/if}
				<button type="submit">Open</button>
			</form>
			<div class="footer">&copy; {new Date().getFullYear()} KalaMaps</div>
		</div>
	</div>
{:else}
	<ShareViewer {data} />
{/if}

<style>
	.gate-page {
		position: fixed;
		inset: 0;
		display: flex;
		justify-content: center;
		align-items: center;
		padding: 1.25rem;
		box-sizing: border-box;
		background-image: url('/images/bg.webp');
		background-size: cover;
		background-position: center;
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
		overflow: auto;
	}
	.gate-container {
		background: white;
		border-radius: 12px;
		box-shadow: 0 4px 20px rgba(0, 0, 0, 0.1);
		padding: 2.5rem;
		text-align: center;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		max-width: 420px;
		margin: 0 auto;
	}
	.logo {
		margin-bottom: 0.75rem;
		width: 96px;
		height: 96px;
		flex-shrink: 0;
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
		line-height: 1.3;
		margin: 0.5rem 0 0.75rem;
	}
	.body {
		color: #666;
		font-size: 0.9375rem;
		line-height: 1.6;
		margin: 0 0 1rem;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		width: 100%;
	}
	input {
		padding: 0.6rem 0.75rem;
		border: 1px solid #ccc;
		border-radius: 6px;
		font-size: 1rem;
		color: #333;
		background: white;
	}
	button {
		padding: 0.6rem 0.75rem;
		border: 0;
		border-radius: 6px;
		background: #333;
		color: white;
		font-size: 1rem;
		cursor: pointer;
	}
	.err {
		color: #c0392b;
		font-size: 0.875rem;
		margin: 0;
	}
	.footer {
		color: #999;
		font-size: 0.75rem;
		margin-top: 1.75rem;
	}
</style>
