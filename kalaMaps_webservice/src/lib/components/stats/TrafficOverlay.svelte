<!--
  The Traffic map overlay's furniture on the map: the cell inspector cards (pinned, and the hovered
  cell beside it), and for the flow its pause button and the line that says why there is none.
-->
<script lang="ts">
	import type { TrafficState } from '$lib/utils/trafficLayer';
	import { flowPaused } from '$lib/stores/h3HeatmapStore';
	import CellInspectorCard from '$lib/components/stats/CellInspectorCard.svelte';

	let { view = null, onunpin }: { view?: TrafficState | null; onunpin: () => void } = $props();
</script>

{#if view?.flow}
	<div class="flow-bar">
		{#if view.flow.status === 'zoom'}
			<span class="flow-note">Zoom in to see the flow</span>
		{:else if view.flow.status === 'loading'}
			<span class="flow-note">Loading the flow…</span>
		{:else if view.flow.status === 'failed'}
			<span class="flow-note">The flow could not be drawn</span>
		{:else if view.flow.status === 'empty'}
			<span class="flow-note">No traffic recorded here</span>
		{:else}
			<button
				class="flow-pause"
				aria-label={$flowPaused ? 'Move the streams' : 'Pause the streams'}
				title={$flowPaused ? 'Move' : 'Pause'}
				onclick={() => flowPaused.set(!$flowPaused)}
			>
				<span class="material-icons">{$flowPaused ? 'play_arrow' : 'pause'}</span>
			</button>
		{/if}
	</div>
{/if}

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
	/* Top centre: clear of the zoom stack, the cards and the legend. */
	.flow-bar {
		position: absolute;
		top: 8px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 3;
	}
	@media (max-width: 1023px) {
		.flow-bar {
			top: 64px;
		}
	}
	.flow-note,
	.flow-pause {
		background: var(--km-surface-deep);
		color: var(--km-text);
		box-shadow: 0 1px 6px var(--km-shadow-60);
	}
	.flow-note {
		display: block;
		padding: 7px 14px;
		border-radius: 999px;
		font-size: 13px;
		white-space: nowrap;
	}
	.flow-pause {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border: 0;
		border-radius: 50%;
		cursor: pointer;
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
