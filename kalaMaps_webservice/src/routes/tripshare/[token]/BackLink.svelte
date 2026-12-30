<!-- The way back into the app, for a signed-in viewer only. Mounted through
     backLink.ts, so a guest loads none of it. The styles travel inside the script:
     SvelteKit puts an on-demand component's stylesheet into every visitor's page. -->
<svelte:options css="injected" />

<a
	class="backlink"
	href="/map"
	data-sveltekit-reload
	title="Back to KalaMaps"
	aria-label="Back to KalaMaps"
>
	<span><img src="/images/logo.svg?v=4" alt="" /></span>
</a>

<style>
	.backlink {
		position: fixed;
		top: 12px;
		left: 12px;
		z-index: 6;
		display: grid;
		place-items: center;
		width: 34px;
		height: 34px;
		border-radius: 50%;
	}
	span {
		display: grid;
		place-items: center;
		width: 34px;
		height: 34px;
		border-radius: 50%;
		background: var(--km-glass-share);
		box-shadow: 0 2px 8px var(--km-shadow-40);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
	}
	.backlink:hover span {
		background: var(--km-glass-share-hover);
	}
	img {
		width: 30px;
		height: 30px;
	}
	/* In the viewer: right of the chart button, under the top bar; gone with it while the
	   chart panel is open. */
	:global(.tripshare-map) .backlink {
		position: absolute;
		top: var(--tripshare-ctrl-top, 60px);
		left: 54px;
	}
	:global(.tripshare-map:has(.graphpanel)) .backlink {
		display: none;
	}
	/* A 44 px target on the phone around the same circle. */
	@media (max-width: 640px) {
		.backlink {
			width: 44px;
			height: 44px;
			margin: -5px;
		}
	}
</style>
