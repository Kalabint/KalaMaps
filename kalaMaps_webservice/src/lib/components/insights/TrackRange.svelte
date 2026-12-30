<!--
  The track date range for an insights panel: one line of presets and the
  range; the range opens the full DatePanel in place.
-->
<script lang="ts">
	import FoldLine from '$lib/components/insights/FoldLine.svelte';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import { dateText } from '$lib/utils/dateLabels';
	import { matchPreset, PRESETS, type RangePreset } from '$lib/utils/trackRangePreset';

	let {
		t_start = $bindable(),
		t_end = $bindable(),
		presets = true
	}: {
		t_start: Date;
		t_end: Date;
		/** The presets on the closed line; the date panel has its own. */
		presets?: boolean;
	} = $props();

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
		onclick={() => (open = !open)}>{dateText(t_start)} – {dateText(t_end)}</FoldLine
	>
	{#if presets && !open}
		<div class="km-bar">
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
	/* Same rule as the range line's top border: closes the expanded panel off from
	   whatever sits below (the device list). */
	.tr-panel {
		border-bottom: 1px solid var(--km-border-field);
	}
	/* DatePanel is .side-panel: absolute, 300 px, radius, shadow. */
	.tr-panel > :global(.side-panel) {
		position: static;
		flex: 0 0 auto;
		width: 100%;
		max-height: none;
		overflow: visible;
		border: none;
		border-top: 1px solid var(--km-border-field);
		border-radius: 0;
		background: transparent;
		box-shadow: none;
	}
</style>
