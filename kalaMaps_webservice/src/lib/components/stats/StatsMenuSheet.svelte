<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import StatsToolMenu from './StatsToolMenu.svelte';

	/** href of the tool page hosting the sheet — forwarded to StatsToolMenu. */
	export let current: string;

	const dispatch = createEventDispatcher();

	let sheetEl: HTMLDivElement;

	// Close on tap/click outside the sheet. pointerdown, not click: the click
	// that OPENED the sheet finishes bubbling after mount and would close it
	// again immediately, while its pointerdown fired before the listener existed.
	// The bottom bar does NOT count as outside — the sheet is its extension, and
	// the bar's Statistics item TOGGLES the sheet: an outside-close on its
	// pointerdown would race the toggle and net to "re-open" instead of "close".
	onMount(() => {
		const onPointerDown = (e: PointerEvent) => {
			const t = e.target as Element;
			if (sheetEl && !sheetEl.contains(t) && !t.closest('.bottom-menu')) dispatch('close');
		};
		document.addEventListener('pointerdown', onPointerDown, true);
		return () => document.removeEventListener('pointerdown', onPointerDown, true);
	});
</script>

<svelte:window
	on:keydown={(e) => {
		if (e.key === 'Escape') dispatch('close');
	}}
/>

<!-- Rendered inside SidebarLayout's bottom slot, next to BottomMenu: the
     positioned ancestor is the sidebar container, so bottom:56px sits flush
     on the 56px bar both on mobile (full-viewport container) and on desktop
     (400px sidebar — the sheet spans exactly the bar's width). -->
<div class="stats-sheet" bind:this={sheetEl} transition:fly={{ y: 24, duration: 180 }}>
	<StatsToolMenu {current} on:close />
</div>

<style>
	.stats-sheet {
		position: absolute;
		bottom: 56px;
		left: 0;
		right: 0;
		z-index: 1000; /* same layer as the bar's account popup, above map controls */
		box-sizing: border-box;
		padding: 12px 16px 6px;
		background-color: #1e1e1e;
		border: 1px solid #333;
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		box-shadow: 0 -6px 20px rgba(0, 0, 0, 0.45);
	}
</style>
