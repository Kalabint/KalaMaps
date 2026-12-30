<!--
  The map's own loading indicator, naming the layers that are loading
  (stores/mapLoading.ts) and coming up only once a load has lasted long enough to
  be worth showing (utils/loadGate.ts). It sits in the top bar's free middle
  (`inBar`), by what was just touched; a page that shows the map without the bar
  has it in the notice pill (lib/notices). Click-through.
-->
<script lang="ts">
	import { mapLoading } from '$lib/stores/mapLoading';
	import { clearNotice, raiseNotice } from '$lib/notices/store';

	let { inBar = false }: { inBar?: boolean } = $props();

	const text = $derived($mapLoading.visible ? `Loading ${$mapLoading.names.join(', ')}` : null);
	$effect(() => {
		if (inBar || !text) return;
		raiseNotice({ id: 'map-loading', severity: 'loading', message: text });
		return () => clearNotice('map-loading');
	});
</script>

{#if inBar && text}
	<div class="map-loading" data-testid="map-loading" role="status">
		<span class="spinner" aria-hidden="true"></span>
		<span>{text}</span>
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
