<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'pulse-hero',
		title: 'Day overview',
		description: 'The day’s distance against a typical day, with the distance-by-time chart.',
		needs: ['detail', 'cellDiscovery'],
		defaultOn: true,
		order: 10,
		wide: true
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import PulseChart from '$lib/components/insights/PulseChart.svelte';
	import { driveTopKmh } from '$lib/utils/driveSummary';
	import { fmtDuration } from '$lib/utils/route_eta.js';
	import { clockAt, longDay, whenLabel } from '$lib/utils/dateLabels';
	import { cumAt, dayCurves, fmtKm, localMidnight, medianCurve } from '$lib/utils/pulseCurves';
	import { cellsFor } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const selCell = $derived(cellsFor(ctx.days, ctx.byDay)[ctx.days.indexOf(ctx.day)] ?? null);
	const dayTrips = $derived((ctx.detail?.trips ?? []).filter((t) => t.day === ctx.day));
	/** The day's trips that have a top speed (driveTopKmh). */
	const tops = $derived(dayTrips.map((t) => driveTopKmh(t)).filter((v) => v !== null));

	const curves = $derived(dayCurves(ctx.days, ctx.series, ctx.todayLabel ? ctx.nowMs : null));
	const selCurve = $derived(curves.get(ctx.day) ?? []);
	const otherCurves = $derived(
		ctx.days.filter((d) => d !== ctx.day && d !== ctx.todayLabel).map((d) => curves.get(d) ?? [])
	);
	const typical = $derived(otherCurves.length >= 2 ? medianCurve(otherCurves) : []);

	/** km vs the other days' median at the same time of day; at 24:00 for a past day. */
	const vsTypical = $derived.by(() => {
		if (!typical.length || !selCurve.length) return null;
		const h = ctx.isToday ? (ctx.nowMs - localMidnight(ctx.day)) / 3_600_000 : 24;
		return { delta: cumAt(selCurve, h) - cumAt(typical, h), typ: cumAt(typical, h) };
	});

	const dayText = $derived(ctx.isToday ? 'today' : longDay(ctx.day));

	const stale = $derived(ctx.isToday && (ctx.lastFixMs ?? 0) < ctx.nowMs - 48 * 3_600_000);
	const liveTodayM = $derived(
		ctx.todayLabel
			? ctx.liveExtra.reduce((a, [t, m]) => (t >= localMidnight(ctx.todayLabel!) ? a + m : a), 0)
			: 0
	);
</script>

<section class="card hero">
	<div class="hero-top">
		<div>
			<div class="eyebrow">
				<!-- Before the first answer there is no day; the line keeps its height. -->
				{dayText || (ctx.lastFixMs ? '' : '\u00a0')}
				{#if ctx.lastFixMs}{dayText ? '· ' : ''}last fix {whenLabel(
						ctx.lastFixMs,
						ctx.todayLabel
					)}{/if}
			</div>
			{#if stale || (!selCell && !(ctx.isToday && liveTodayM > 0))}
				<!-- No rows that day, or the read failed (the header names it): no figure, not 0. -->
				<div class="big quiet">–</div>
			{:else}
				<div class="big">
					{fmtKm(((selCell?.distanceM ?? 0) + (ctx.isToday ? liveTodayM : 0)) / 1000)}<span
						class="unit">km</span
					>
				</div>
				{#if vsTypical}
					<div class="delta" class:up={vsTypical.delta > 0.05} class:down={vsTypical.delta < -0.05}>
						{vsTypical.delta >= 0 ? '▲' : '▼'}
						{fmtKm(Math.abs(vsTypical.delta))} km vs typical
						{ctx.isToday ? `by ${clockAt(ctx.nowMs)}` : 'day'}
						<span class="muted">({fmtKm(vsTypical.typ)} km)</span>
					</div>
				{/if}
			{/if}
		</div>
		<div class="hero-tiles">
			<div class="mini">
				<span>moving</span><b>{selCell ? fmtDuration(selCell.movingS) : '–'}</b>
			</div>
			<div class="mini"><span>trips</span><b>{ctx.detail ? dayTrips.length : '–'}</b></div>
			<div class="mini">
				<span>top speed</span><b
					>{tops.length ? Math.max(...tops) : '–'}
					{#if tops.length}<small>km/h</small>{/if}</b
				>
			</div>
			{#if ctx.isToday && ctx.detail?.cellDiscovery}
				<div class="mini accent">
					<span>new cells</span><b>{ctx.detail.cellDiscovery.newToday}</b>
				</div>
			{/if}
		</div>
	</div>
	{#if ctx.detail}
		<PulseChart
			curve={selCurve}
			others={otherCurves}
			dayStartMs={localMidnight(ctx.day)}
			tripEnds={dayTrips.map((t) => t.endedAt)}
			live={ctx.isToday && !stale}
			highlight={ctx.hoverTrip}
		/>
	{:else}
		<div class="chart-ph"></div>
	{/if}
</section>

<style>
	.hero {
		background: linear-gradient(160deg, var(--km-surface-hero) 0%, var(--km-surface-sunk) 45%);
		border-color: var(--km-accent-30);
	}
	.hero-top {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 6px;
	}
	.eyebrow {
		color: var(--km-text-blue-grey);
		font-size: 12px;
	}
	.big {
		color: var(--km-text-strong);
		font-size: 44px;
		font-weight: 700;
		line-height: 1.1;
		font-variant-numeric: tabular-nums;
	}
	.big .unit {
		margin-left: 6px;
		color: var(--km-text-blue-grey);
		font-size: 18px;
		font-weight: 500;
	}
	.big.quiet {
		color: var(--km-text-faint-3);
	}
	.delta {
		color: var(--km-text-4);
		font-size: 12.5px;
		font-variant-numeric: tabular-nums;
	}
	.delta.up {
		color: var(--km-ok-up);
	}
	.delta.down {
		color: var(--km-danger-pale);
	}
	.hero-tiles {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 8px;
	}
	.mini {
		display: flex;
		flex-direction: column;
		min-width: 78px;
		padding: 7px 10px;
		background: var(--km-inset);
		border: 1px solid var(--km-accent-30);
		border-radius: 8px;
	}
	.mini span {
		color: var(--km-text-muted);
		font-size: 10.5px;
	}
	.mini b {
		font-size: 17px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.mini small {
		color: var(--km-text-muted);
		font-size: 10px;
		font-weight: 400;
	}
	.mini.accent {
		border-color: var(--km-ok-border);
	}
	.chart-ph {
		height: 248px;
	}
	@media (max-width: 600px) {
		.hero-tiles {
			display: grid;
			grid-template-columns: repeat(auto-fit, minmax(68px, 1fr));
			width: 100%;
		}
		.mini {
			min-width: 0;
		}
	}
</style>
