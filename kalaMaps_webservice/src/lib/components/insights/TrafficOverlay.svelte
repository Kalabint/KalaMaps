<!--
  The Traffic map overlay's furniture on the map: the cell inspector cards (pinned, and the hovered
  cell beside it), and for the flow the notice that says why there is none. That it is loading is the
  map's loading indicator's to say (MapLoadingChip).
-->
<script lang="ts">
	import { clearNotice, raiseNotice } from '$lib/notices/store';
	import type { TrafficState } from '$lib/utils/trafficLayer';
	import CellInspectorCard from '$lib/components/insights/CellInspectorCard.svelte';

	let { view = null, onunpin }: { view?: TrafficState | null; onunpin: () => void } = $props();

	const FLOW_NOTES = {
		zoom: 'Zoom in to see the flow',
		empty: 'No traffic recorded here',
		failed: 'The flow could not be drawn'
	};
	const flowNote = $derived.by(() => {
		const status = view?.flow?.status;
		return status && status !== 'ready' && status !== 'loading' ? FLOW_NOTES[status] : null;
	});
	// Raised only as the words change: a raise brings a notice hidden by a double click back.
	$effect(() => {
		if (!flowNote) return;
		raiseNotice({ id: 'traffic-flow', severity: 'local', message: flowNote });
		return () => clearNotice('traffic-flow');
	});
</script>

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
