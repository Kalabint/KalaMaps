<!--
  The map's own loading indicator, naming the layers that are loading
  (stores/mapLoading.ts) and coming up only once a load has lasted long enough to
  be worth showing (utils/loadGate.ts). It sits in the top bar's free middle
  (`inBar`), by what was just touched; a page that shows the map without the bar
  has it over the map, top left, clear of the map's own controls. Click-through.
-->
<script lang="ts">
	import { mapLoading } from '$lib/stores/mapLoading';

	let { inBar = false }: { inBar?: boolean } = $props();
</script>

{#if $mapLoading.visible}
	<div class="map-loading" class:over-map={!inBar} data-testid="map-loading" role="status">
		<span class="spinner" aria-hidden="true"></span>
		<span>Loading {$mapLoading.names.join(', ')}</span>
	</div>
{/if}

<style>
	.map-loading {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		color: var(--km-text-2);
		font-size: 12px;
		pointer-events: none;
	}
	.over-map {
		position: absolute;
		z-index: 2;
		left: 10px;
		/* Under a phone's full-width header, the same 56px MapShell offsets its
		   controls by. */
		top: 62px;
		max-width: calc(100% - 20px);
		padding: 4px 10px;
		background: var(--km-glass-soft);
		border-radius: 4px;
	}
	/* ≥1024px: past where a floating sidebar column ends (40px from the edge and
	   400px wide), as DeviceCard does. */
	@media (min-width: 1024px) {
		.over-map {
			left: 450px;
			top: 10px;
		}
	}
	.map-loading > span:last-child {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.spinner {
		flex-shrink: 0;
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid var(--km-border-strong);
		border-top-color: var(--km-accent);
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
