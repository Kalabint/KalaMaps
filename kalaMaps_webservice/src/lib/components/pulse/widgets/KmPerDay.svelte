<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'km-per-day',
		title: 'km per day',
		description: 'Distance for each day of the range; pick a day to show it in the other widgets.',
		area: 'main',
		needs: [],
		defaultOn: true,
		order: 30,
		wide: true
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { fmtDistance } from '$lib/utils/route_eta.js';
	import { dayLabel, longDay } from '$lib/utils/dateLabels';
	import { fmtKm } from '$lib/utils/pulseCurves';
	import { cellsFor } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const cells = $derived(cellsFor(ctx.days, ctx.byDay));
	const peakM = $derived(Math.max(1000, ...cells.map((c) => c?.distanceM ?? 0)));
</script>

<section class="card" aria-label="Distance per day">
	<div class="card-head">
		<h3>km per day</h3>
		<span class="muted">pick a day</span>
	</div>
	<div class="bars" style:--n={ctx.days.length}>
		{#each ctx.days as d, i (d)}
			{@const m = cells[i]?.distanceM ?? 0}
			<button
				class="bar-col"
				class:sel={d === ctx.day}
				class:today={d === ctx.todayLabel}
				onclick={() => ctx.selectDay(d)}
				title="{longDay(d)}: {fmtDistance(m)}"
			>
				<span class="bar-km">{m > 0 ? fmtKm(m / 1000) : ''}</span>
				<span class="bar-track">
					<span class="bar" style:height="{m > 0 ? Math.max(4, (m / peakM) * 100) : 0}%"></span>
				</span>
				<span class="bar-day">{ctx.days.length > 14 ? Number(d.slice(8)) : dayLabel(d)}</span>
			</button>
		{/each}
	</div>
</section>

<style>
	.bars {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		gap: 4px;
		height: 128px;
	}
	.bar-col {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		min-width: 0;
		padding: 2px 0;
		background: none;
		border: 1px solid transparent;
		border-radius: 6px;
		color: #9e9e9e;
		font: inherit;
		cursor: pointer;
	}
	.bar-col:hover {
		background: #2a2a2a;
	}
	.bar-col.sel {
		background: #1f2a3d;
		border-color: #3b82f6;
	}
	.bar-km {
		min-height: 13px;
		color: #ddd;
		font-size: 10.5px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.bar-track {
		flex: 1;
		display: flex;
		align-items: flex-end;
		width: 70%;
		max-width: 34px;
		border-bottom: 1px solid #444;
	}
	.bar {
		width: 100%;
		background: linear-gradient(180deg, #60a5fa, #2563eb);
		border-radius: 3px 3px 0 0;
	}
	.bar-col.today .bar {
		background: linear-gradient(180deg, #93c5fd, #3b82f6);
	}
	.bar-day {
		font-size: 10.5px;
	}
	.bar-col.today .bar-day {
		color: #fff;
		font-weight: 700;
	}
</style>
