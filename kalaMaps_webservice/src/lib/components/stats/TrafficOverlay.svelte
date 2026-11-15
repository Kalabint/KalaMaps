<!--
  The Traffic map overlay's furniture on the map: the colour scale, and the
  cell inspector cards (pinned, and the hovered cell beside it).
-->
<script lang="ts">
	import { accelThresh, colorMode } from '$lib/stores/h3HeatmapStore';
	import { legendMax, type TrafficState } from '$lib/utils/trafficLayer';
	import CellInspectorCard from '$lib/components/stats/CellInspectorCard.svelte';

	let { view = null, onunpin }: { view?: TrafficState | null; onunpin: () => void } = $props();
</script>

<div class="map-legend">
	<div class="legend-bar"></div>
	<div class="legend-labels">
		<span>0</span>
		<span>{legendMax($colorMode, $accelThresh)}</span>
	</div>
</div>
<div class="inspector-stack">
	{#if view?.pinned}
		<CellInspectorCard
			title="Pinned"
			pinned
			scalars={view.pinned}
			dirBins={view.pinnedDir}
			on:close={onunpin}
		/>
	{/if}
	{#if view?.hover && view.hover.h3_index !== view.pinned?.h3_index}
		<CellInspectorCard title="Hover" scalars={view.hover} dirBins={view.hoverDir} />
	{/if}
</div>

<style>
	/* Bottom left, above the scale: clear of the sidebar column on desktop (MapShell's rule), of the BottomMenu on a phone. */
	.map-legend {
		position: absolute;
		left: 10px;
		bottom: 100px;
		z-index: 2;
		width: 200px;
		padding: 6px 8px;
		background: rgba(30, 30, 30, 0.85);
		border-radius: 4px;
		pointer-events: none;
	}
	@media (min-width: 1024px) {
		.map-legend {
			left: calc(var(--sidebar-width, 400px) + 10px);
			bottom: 64px;
		}
	}
	.legend-bar {
		height: 10px;
		border-radius: 3px;
		width: 100%;
		background: linear-gradient(
			to right,
			rgb(48, 18, 59),
			rgb(49, 151, 223),
			rgb(89, 231, 121),
			rgb(248, 197, 38),
			rgb(237, 60, 15),
			rgb(122, 4, 3)
		);
	}
	.legend-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #888;
		margin-top: 2px;
	}
	/* Top right, clear of the zoom stack (desktop) or below the top bar (phone).
	   The stack is click-through; the cards take pointer events again. */
	.inspector-stack {
		position: absolute;
		top: 8px;
		right: 52px;
		z-index: 3;
		display: flex;
		flex-direction: column;
		gap: 8px;
		pointer-events: none;
	}
	@media (max-width: 1023px) {
		.inspector-stack {
			top: 64px;
			right: 8px;
		}
	}
</style>
