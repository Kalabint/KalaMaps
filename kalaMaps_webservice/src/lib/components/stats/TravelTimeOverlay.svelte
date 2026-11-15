<!-- Travel-time's colour scale on the map, while there are cells to read it against. -->
<script lang="ts">
	import type { TravelTimeState } from '$lib/utils/travelTimeLayer';

	let { view }: { view: TravelTimeState } = $props();
</script>

{#if view.stats && view.stats.cellCount > 0}
	<div
		class="map-legend"
		title="H3 res-10 flood fill (~114 m cells). Only expands into cells with historical GPS data — no data = wall."
	>
		<div class="legend-bar"></div>
		<div class="legend-labels">
			<span>0 min</span>
			<span>{view.minutes} min</span>
		</div>
	</div>
{/if}

<style>
	/* The Traffic map's legend slot (TrafficOverlay): bottom left, clear of the sidebar column and the BottomMenu. */
	.map-legend {
		position: absolute;
		left: 10px;
		bottom: 100px;
		z-index: 2;
		width: 200px;
		padding: 6px 8px;
		background: rgba(30, 30, 30, 0.85);
		border-radius: 4px;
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
</style>
