<!-- MapShell without MapLibre: hands the page a map that loads at once and renders
     the page's overlay without a map, so no deck.gl layer is made. -->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';

	let {
		onmapready,
		overlay
	}: {
		onmapready?: (map: unknown, container: HTMLDivElement) => (() => void) | void;
		overlay?: Snippet<[null]>;
	} = $props();

	let container: HTMLDivElement;

	onMount(() => {
		const map = {
			on: (event: string, handler: () => void) => {
				// Later, as MapLibre does: the page is mounted by then.
				if (event === 'load') queueMicrotask(handler);
			},
			resize: () => {},
			getZoom: () => 14
		};
		return onmapready?.(map, container) || undefined;
	});
</script>

<div bind:this={container}>{@render overlay?.(null)}</div>
