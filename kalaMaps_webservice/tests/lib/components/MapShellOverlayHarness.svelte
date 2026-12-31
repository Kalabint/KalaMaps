<script lang="ts">
	import MapShell from '../../../src/lib/components/map/MapShell.svelte';
	import DeckGLOverlay from '../../../src/lib/components/map/DeckGLOverlay.svelte';

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let { layerConfigs }: { layerConfigs: any[] } = $props();
</script>

<MapShell initialViewState={{ longitude: 8, latitude: 47, zoom: 10 }}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay {map} {layerConfigs} />
		{/if}
	{/snippet}
</MapShell>
