<!--
  A statistics tool's panel column. Modules stack top to bottom; a DevicePanel
  inside docks edge to edge under a divider and takes the free height.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<!-- km-scroll (app.css): the shared scrollbar, for when this scrolls on a phone. -->
<div class="sp km-scroll">{@render children()}</div>

<style>
	.sp {
		display: flex;
		flex: 1 1 100%;
		flex-direction: column;
		height: 100%;
	}
	.sp > :global(.device-panel) {
		flex: 1 1 0;
		min-height: 220px;
		height: auto;
		border-top: 2px solid var(--km-border-field);
		background: transparent;
		box-shadow: none;
	}
	.sp > :global(.device-panel) :global(.device-list-container) {
		padding-bottom: 0;
	}
	@media (max-width: 1023px) {
		.sp {
			height: auto;
			max-height: 60vh;
			max-height: 60dvh;
			overflow-y: auto;
		}
		.sp > :global(.device-panel) {
			flex: 0 0 auto;
			min-height: 0;
			max-height: 30vh;
			max-height: 30dvh;
		}
	}
	/* A low window: a share of it is under three rows. The list takes its own
	   height and the whole column scrolls. */
	@media (max-width: 1023px) and (max-height: 750px) {
		.sp > :global(.device-panel) {
			max-height: none;
		}
	}
</style>
