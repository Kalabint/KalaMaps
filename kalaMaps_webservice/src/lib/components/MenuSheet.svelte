<!--
  A sheet over the bottom menu on a phone: the statistics tools, the settings
  pages. Positioned against the nearest positioned ancestor, flush on the 56px
  bar (bottom: 56px); scrolls when its content is taller than the space above.
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { fly } from 'svelte/transition';

	let { onclose, children }: { onclose: () => void; children: Snippet } = $props();

	let sheetEl: HTMLDivElement;

	// Close on tap/click outside the sheet. pointerdown, not click: the click
	// that OPENED the sheet finishes bubbling after mount and would close it
	// again immediately, while its pointerdown fired before the listener existed.
	// The bottom bar does NOT count as outside: the sheet is its extension, and
	// the bar's item TOGGLES the sheet: an outside-close on its pointerdown would
	// race the toggle and net to "re-open" instead of "close".
	onMount(() => {
		const onPointerDown = (e: PointerEvent) => {
			const t = e.target as Element;
			if (sheetEl && !sheetEl.contains(t) && !t.closest('.bottom-menu')) onclose();
		};
		document.addEventListener('pointerdown', onPointerDown, true);
		return () => document.removeEventListener('pointerdown', onPointerDown, true);
	});
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') onclose();
	}}
/>

<div class="menu-sheet km-scroll" bind:this={sheetEl} transition:fly={{ y: 24, duration: 180 }}>
	{@render children()}
</div>

<style>
	.menu-sheet {
		position: absolute;
		bottom: 56px;
		left: 0;
		right: 0;
		z-index: 1000; /* same layer as the bar's account popup, above map controls */
		box-sizing: border-box;
		/* dvh like .app-layout: on a phone 100vh counts the browser toolbars as
		   page, so a long sheet ran past the top of the layout and did not scroll
		   itself. contain: the end of the list does not scroll the page on. */
		max-height: calc(100vh - 56px - 48px);
		max-height: calc(100dvh - 56px - 48px);
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 12px 16px 6px;
		background-color: #1e1e1e;
		border: 1px solid #333;
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		box-shadow: 0 -6px 20px rgba(0, 0, 0, 0.45);
	}
</style>
