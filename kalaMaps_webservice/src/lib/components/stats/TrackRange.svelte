<!--
  The track date range for a statistics panel: one line of presets and the
  range; the range opens the full DatePanel in place.
-->
<script lang="ts">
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
	<button
		class="tr-range"
		class:open
		class:custom={active === null}
		title={open ? 'Close the date selector' : 'Exact dates and shifting'}
		onclick={() => (open = !open)}
	>
		<span class="material-icons">date_range</span>
		{dayLabel(t_start)} – {dayLabel(t_end)}
		<span class="material-icons">{open ? 'expand_less' : 'expand_more'}</span>
	</button>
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
	.tr-dates {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 14px;
		border-top: 1px solid #525252;
	}
	.tr-range {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 6px;
		margin: -4px -6px;
		border-radius: 4px;
		background: none;
		border: none;
		color: #eee;
		font-size: 13px;
		cursor: pointer;
	}
	.tr-range .material-icons {
		font-size: 18px;
		color: #999;
	}
	.tr-range .material-icons:last-child {
		margin-left: auto;
	}
	.tr-range.custom .material-icons,
	.tr-range:hover,
	.tr-range:hover .material-icons {
		color: #fff;
	}
	.tr-presets {
		display: flex;
		gap: 6px;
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
	.tr-presets button.active,
	.tr-range.custom {
		background: #3b82f6;
		color: #fff;
	}
	.tr-presets button.active {
		border-color: #3b82f6;
	}
	/* Same rule as .tr-dates' top border: closes the expanded panel off from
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
