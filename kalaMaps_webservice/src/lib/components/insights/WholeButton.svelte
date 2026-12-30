<!--
  Out of a zoomed chart, back to all of it; while nothing is zoomed, how to zoom
  stands in its room. It lies beside a chart, never over one, and takes the same
  room either way, so that nothing moves as it comes and goes.
-->
<script lang="ts">
	import ZoomHint from './ZoomHint.svelte';

	let {
		label,
		zoomed,
		onclick,
		compact = false,
		ctrl = false
	}: {
		label: string;
		zoomed: boolean;
		onclick: () => void;
		/** The icon alone, and no hint: the parent puts that elsewhere. */
		compact?: boolean;
		/** Zooming takes Ctrl here (ZoomHint). */
		ctrl?: boolean;
	} = $props();
</script>

<span class="slot">
	<button
		type="button"
		class="whole"
		class:compact
		class:off={!zoomed}
		aria-label={label}
		{onclick}
	>
		<span class="material-icons" aria-hidden="true">zoom_out_map</span>{compact ? '' : label}
	</button>
	{#if !compact}
		<span class="hint" class:off={zoomed}><ZoomHint {ctrl} /></span>
	{/if}
</span>

<style>
	/* Both in one cell: the room is that of the wider one. */
	.slot {
		display: inline-grid;
		align-self: stretch;
		align-items: stretch;
	}
	.slot > * {
		grid-area: 1 / 1;
	}
	.off {
		visibility: hidden;
	}
	.hint {
		display: flex;
		align-items: center;
		justify-content: center;
	}
	/* The shape of the chart bar's buttons. */
	.whole {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		padding: 0 8px;
		background: var(--km-surface);
		color: var(--km-text-3);
		border: 1px solid var(--km-border);
		border-radius: 4px;
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
	}
	/* A phone's bar is full: no wider than the icon needs. */
	.whole.compact {
		padding: 0 6px;
	}
	.material-icons {
		font-size: 14px;
	}
</style>
