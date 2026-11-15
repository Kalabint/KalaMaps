<!--
  The track date range for a statistics panel: one line of presets and the
  range; the range opens the full DatePanel in place.
-->
<script lang="ts">
	import FoldLine from '$lib/components/stats/FoldLine.svelte';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import { dayLabel } from '$lib/utils/dayLabel';
	import { matchPreset, PRESETS, type RangePreset } from '$lib/utils/trackRangePreset';

	let { t_start = $bindable(), t_end = $bindable() }: { t_start: Date; t_end: Date } = $props();

	let open = $state(false);
	// What the range IS, not what was clicked: a range from the date panel, a shift
	// or a drive link marks a preset when it equals one, else the range line.
	let active = $derived(matchPreset(t_start, t_end));

	function apply(p: RangePreset): void {
		[t_start, t_end] = p.range(new Date());
	}
</script>

<div class="tr-dates">
	<FoldLine
		icon="date_range"
		{open}
		active={active === null}
		title={open ? 'Close the date selector' : 'Exact dates and shifting'}
		onclick={() => (open = !open)}>{dayLabel(t_start)} – {dayLabel(t_end)}</FoldLine
	>
	{#if !open}
		<div class="tr-presets">
			{#each PRESETS as p (p.key)}
				<button
					class:active={active === p.key}
					aria-pressed={active === p.key}
					onclick={() => apply(p)}>{p.label}</button
				>
			{/each}
		</div>
	{/if}
</div>
{#if open}<div class="tr-panel"><DatePanel bind:t_start bind:t_end /></div>{/if}

<style>
	/* The presets sit under the range line, 8 px apart as before (the line's own
	   10 px padding sets the rest). */
	.tr-presets {
		display: flex;
		gap: 6px;
		margin-top: -2px;
		padding: 0 14px 10px;
	}
	.tr-presets button {
		flex: 1 1 auto;
		padding: 4px 6px;
		background: transparent;
		border: 1px solid #737373;
		border-radius: 4px;
		color: #fff;
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
	}
	.tr-presets button:hover {
		background: #404040;
	}
	/* The app's active look, as `.seg .on` in app.css. */
	.tr-presets button.active {
		background: #3b82f6;
		border-color: #3b82f6;
		color: #fff;
	}
	/* Same rule as the range line's top border: closes the expanded panel off from
	   whatever sits below (the device list). */
	.tr-panel {
		border-bottom: 1px solid #525252;
	}
	/* DatePanel is .side-panel: absolute, 300 px, radius, shadow. */
	.tr-panel > :global(.side-panel) {
		position: static;
		flex: 0 0 auto;
		width: 100%;
		max-height: none;
		overflow: visible;
		border: none;
		border-top: 1px solid #525252;
		border-radius: 0;
		background: transparent;
		box-shadow: none;
	}
</style>
