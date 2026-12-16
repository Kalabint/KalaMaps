<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'km-per-day',
		title: 'km per day',
		description: 'Distance for each day of the range; pick a day to show it in the other widgets.',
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

	// More than 14 days: too narrow for a label per day.
	const dense = $derived(ctx.days.length > 14);
	const selIdx = $derived(ctx.days.indexOf(ctx.day));
	const todayIdx = $derived(ctx.todayLabel ? ctx.days.indexOf(ctx.todayLabel) : -1);

	/** Swiss short date "18.11." for a YYYY-MM-DD. */
	const shortDate = (d: string) => `${Number(d.slice(8))}.${Number(d.slice(5, 7))}.`;

	/** Day label for column i; '' keeps the slot but prints nothing. */
	function dayText(i: number): string {
		const d = ctx.days[i];
		if (!dense) return dayLabel(d);
		if (i === selIdx) return shortDate(d);
		// A date is ~30 px, a column ~11 px, so neighbours closer than 4 columns collide.
		const near = (j: number) => j >= 0 && Math.abs(i - j) < 4;
		if (i === todayIdx) return near(selIdx) ? '' : shortDate(d);
		const tick = (ctx.days.length - 1 - i) % 7 === 0;
		return tick && !near(selIdx) && !near(todayIdx) ? shortDate(d) : '';
	}

	/** Value label: unit on every value, except the rounded 8-14 day mode (the card head names km). */
	function kmText(i: number, m: number): string {
		if (m <= 0) return '';
		if (dense) return i === selIdx ? `${fmtKm(m / 1000)} km` : '';
		return ctx.days.length > 7 ? String(Math.round(m / 1000)) : `${fmtKm(m / 1000)} km`;
	}

	/** Keep the dense labels inside the card at the first/last columns. */
	function anchor(i: number): string {
		if (!dense) return 'mid';
		if (i < 3) return 'start';
		if (i >= ctx.days.length - 3) return 'end';
		return 'mid';
	}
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
				<span class="bar-km"><span class="km-text {anchor(i)}">{kmText(i, m)}</span></span>
				<span class="bar-track">
					<span class="bar" style:height="{m > 0 ? Math.max(4, (m / peakM) * 100) : 0}%"></span>
				</span>
				<span class="bar-day"><span class="km-text {anchor(i)}">{dayText(i)}</span></span>
			</button>
		{/each}
	</div>
</section>

<style>
	.bars {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		gap: 2px;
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
		border: 0;
		border-radius: 0;
		color: #9e9e9e;
		font: inherit;
		cursor: pointer;
	}
	.bar-col:hover {
		background: #2a2a2a;
	}
	.bar-col.sel {
		background: #1c2230;
	}
	.bar-km {
		position: relative;
		align-self: stretch;
		height: 13px;
		color: #ddd;
		font-size: 10.5px;
		font-variant-numeric: tabular-nums;
		line-height: 13px;
		white-space: nowrap;
	}
	.km-text {
		position: absolute;
		bottom: 0;
	}
	.km-text.mid {
		left: 50%;
		transform: translateX(-50%);
	}
	.km-text.start {
		left: 0;
	}
	.km-text.end {
		right: 0;
	}
	.bar-col.sel .bar-km {
		color: #fff;
		font-weight: 700;
	}
	.bar-track {
		flex: 1;
		display: flex;
		align-items: flex-end;
		align-self: stretch;
		padding: 0 1px;
		border-bottom: 1px solid #444;
	}
	.bar {
		width: 100%;
		background: #2563eb;
		border-radius: 0;
	}
	.bar-col.today .bar {
		background: #3b82f6;
	}
	.bar-col.sel .bar {
		background: #93c5fd;
	}
	.bar-day {
		position: relative;
		align-self: stretch;
		height: 13px;
		font-size: 10px;
		line-height: 13px;
		text-align: center;
		white-space: nowrap;
		overflow: visible;
	}
	.bar-col.today .bar-day {
		color: #fff;
		font-weight: 700;
	}
	.bar-col.sel .bar-day {
		color: #fff;
		font-weight: 700;
	}
</style>
