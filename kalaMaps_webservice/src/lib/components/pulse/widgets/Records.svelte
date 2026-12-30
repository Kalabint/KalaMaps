<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'records',
		title: 'Records',
		description: 'The busiest day, longest trip and top speed of the range.',
		needs: ['detail'],
		defaultOn: true,
		order: 60
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { fmtDistance } from '$lib/utils/route_eta.js';
	import { driveTopKmh } from '$lib/utils/driveSummary';
	import { clockAt, dayLabel, longDay } from '$lib/utils/dateLabels';
	import { cellsFor, replayHref } from '../helpers';
	import type { PulseWidgetCtx, Trip } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const records = $derived.by(() => {
		const trips = ctx.detail?.trips ?? [];
		const cells = cellsFor(ctx.days, ctx.byDay);
		let longest: Trip | null = null;
		let fastest: Trip | null = null;
		for (const t of trips) {
			if (!longest || t.distanceM > longest.distanceM) longest = t;
			if (driveTopKmh(t) !== null && (!fastest || t.maxKmh > fastest.maxKmh)) fastest = t;
		}
		let busiest: { day: string; m: number } | null = null;
		for (let i = 0; i < ctx.days.length; i++) {
			const m = cells[i]?.distanceM ?? 0;
			if (m > 0 && (!busiest || m > busiest.m)) busiest = { day: ctx.days[i], m };
		}
		return { longest, fastest, busiest };
	});
</script>

{#if records.longest || records.busiest}
	<section class="card">
		<div class="card-head"><h3>records · {ctx.range} d</h3></div>
		<div class="list">
			{#if records.busiest}
				{@const b = records.busiest}
				<button class="row rec" onclick={() => ctx.selectDay(b.day)}>
					<span class="material-icons">calendar_today</span>
					<span class="rl">busiest day<small>{longDay(b.day)}</small></span>
					<b>{fmtDistance(b.m)}</b>
				</button>
			{/if}
			{#if records.longest}
				{@const t = records.longest}
				<a class="row rec" href={replayHref(ctx.device.key, t.startedAt, t.endedAt)}>
					<span class="material-icons">straighten</span>
					<span class="rl">longest trip<small>{dayLabel(t.day)} {clockAt(t.startedAt)}</small></span
					>
					<b>{fmtDistance(t.distanceM)}</b>
				</a>
			{/if}
			{#if records.fastest}
				{@const t = records.fastest}
				<a class="row rec" href={replayHref(ctx.device.key, t.startedAt, t.endedAt)}>
					<span class="material-icons">speed</span>
					<span class="rl">top speed<small>{dayLabel(t.day)} {clockAt(t.startedAt)}</small></span>
					<b>{t.maxKmh} km/h</b>
				</a>
			{/if}
		</div>
	</section>
{/if}

<style>
	.rec .material-icons {
		color: var(--km-accent);
		font-size: 18px;
	}
	.rec .rl {
		flex: 1;
		display: flex;
		flex-direction: column;
	}
	.rec small {
		color: var(--km-text-faint);
		font-size: 10.5px;
	}
	.rec b {
		font-variant-numeric: tabular-nums;
	}
</style>
