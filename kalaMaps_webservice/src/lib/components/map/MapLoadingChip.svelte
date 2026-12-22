<!--
  The map's own loading indicator: one chip over the map, naming the layers that
  are loading (stores/mapLoading.ts) and coming up only once a load has lasted
  long enough to be worth showing (utils/loadGate.ts). Top left, clear of the
  map's own controls: right of the sidebar column on desktop, under the phone's
  top bar. Click-through, as the legend stack is.
-->
<script lang="ts">
	import { mapLoading } from '$lib/stores/mapLoading';
</script>

{#if $mapLoading.visible}
	<div class="map-loading" data-testid="map-loading" role="status">
		<span class="spinner" aria-hidden="true"></span>
		<span>Loading {$mapLoading.names.join(', ')}</span>
	</div>
{/if}

<style>
	.map-loading {
		position: absolute;
		z-index: 2;
		left: 10px;
		/* Under the phone's full-width top bar, the same 56px MapShell offsets its
		   controls by. */
		top: 62px;
		display: flex;
		align-items: center;
		gap: 6px;
		max-width: calc(100% - 20px);
		padding: 4px 10px;
		background: var(--km-glass-soft);
		border-radius: 4px;
		color: var(--km-text-2);
		font-size: 12px;
		pointer-events: none;
	}
	/* ≥1024px the floating sidebar column is 40px from the edge and 400px wide,
	   so the chip starts past it, as DeviceCard does. */
	@media (min-width: 1024px) {
		.map-loading {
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
