<!--
  Error face for the PUBLIC share viewer. Wears the login page's clothes (bg.webp +
  the white KalaMaps card) — it is the one other page a stranger can land on, so it
  should look like the product rather than a framework stack trace.

  A link that is over answers 410 and says so. The 404 copy stays non-committal
  ("may or may not be a valid link"): it tells the visitor what to DO, and nothing
  about which tokens exist.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { showBackLink } from './backLink';

	$effect(() => {
		if (page.error?.back) return showBackLink(document.body);
	});

	// Anything that isn't a bad token (a 500 from the DB, say) is our fault, not the
	// link's — don't send that visitor off to badger the person who shared it.
	const badLink = $derived(page.status === 404);
	// 410: the holder of a real link is told that it is over, and nothing else.
	const over = $derived(page.status === 410);
</script>

<svelte:head>
	<title
		>{over ? 'This link is over' : badLink ? 'Trip-Share link not valid' : 'Something went wrong'} ·
		KalaMaps</title
	>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="error-page">
	<div class="error-container">
		<div class="logo">
			<img src="/images/logo.svg?v=4" alt="KalaMaps Logo" />
		</div>

		{#if over}
			<h1>This link is over</h1>
			<p class="body">
				What it showed is no longer shared. Ask the person who sent it for a new one.
			</p>
		{:else if badLink}
			<h1>404 Trip-Share link not valid</h1>
			<p class="body">
				This may or may not be a valid location share link — we can’t tell you which. Please check
				that you copied the whole link, and if it still doesn’t work, contact the person who shared
				it with you.
			</p>
		{:else}
			<h1>Something went wrong</h1>
			<p class="body">
				The share viewer couldn’t load. That’s a problem on our side, not with your link — please
				try again in a moment.
			</p>
			<p class="status">Error {page.status}</p>
		{/if}

		<div class="footer">&copy; {new Date().getFullYear()} KalaMaps</div>
	</div>
</div>

<style>
	.error-page {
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

	.error-container {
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
		/* the app shell is dark (body color #eee) — the white card must not inherit it */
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
		margin: 0;
	}

	.status {
		color: #999;
		font-size: 0.8125rem;
		margin: 1rem 0 0;
	}

	.footer {
		color: #999;
		font-size: 0.75rem;
		margin-top: 1.75rem;
	}
</style>
