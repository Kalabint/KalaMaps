<!--
  The fixed place for the selected drive's details: directly above the bottom
  menu, outside any scroll, so it sits at the same spot on every page. The
  layouts (SidebarLayout, InsightsFrame) own where it goes; the page owns what is
  in it. Without an element in it, it takes no room.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<div class="bottom-dock km-scroll">{@render children()}</div>

<style>
	.bottom-dock {
		flex: none;
		box-sizing: border-box;
		max-height: 50dvh;
		overflow-y: auto;
		background: var(--km-surface-sunk);
		border-top: 1px solid var(--km-border-field);
		color: var(--km-text);
		pointer-events: auto;
	}
	.bottom-dock:not(:has(*)) {
		display: none;
	}
</style>
