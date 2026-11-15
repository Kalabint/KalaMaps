<!--
  The track date range for a statistics panel: one line of presets and the
  range; the range opens the full DatePanel in place.
-->
<script lang="ts">
	import { endOfToday, endOfYesterday, startOfToday, startOfYesterday, subDays } from 'date-fns';
	import DatePanel, { ALL_FROM } from '$lib/components/map/DatePanel.svelte';
	import { dayLabel } from '$lib/utils/dayLabel';

	let { t_start = $bindable(), t_end = $bindable() }: { t_start: Date; t_end: Date } = $props();

	const PRESETS: { key: string; label: string; range: () => [Date, Date] }[] = [
		{ key: 'today', label: 'Today', range: () => [startOfToday(), endOfToday()] },
		{ key: 'yesterday', label: 'Yesterday', range: () => [startOfYesterday(), endOfYesterday()] },
		{ key: '7d', label: '7 days', range: () => [subDays(new Date(), 7), new Date()] },
		{ key: '30d', label: 'Month', range: () => [subDays(new Date(), 30), new Date()] },
		{ key: 'all', label: 'All', range: () => [ALL_FROM, new Date()] }
	];

	let open = $state(false);
	let preset = $state<{ key: string; from: number; to: number } | null>(null);
	let active = $derived(
		preset && preset.from === t_start.getTime() && preset.to === t_end.getTime() ? preset.key : null
	);

	function apply(p: (typeof PRESETS)[number]): void {
		const [a, b] = p.range();
		t_start = a;
		t_end = b;
		preset = { key: p.key, from: a.getTime(), to: b.getTime() };
	}
</script>

<div class="tr-dates">
	<button
		class="tr-range"
		class:open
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
				<button class:active={active === p.key} onclick={() => apply(p)}>{p.label}</button>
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
		padding: 0;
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
	.tr-presets button.active {
		background: rgba(255, 255, 255, 0.2);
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
