<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'range-totals',
		title: 'Full days',
		description:
			'Distance, days moving, trips, moving time and streak over the range, today left out.',
		needs: [],
		defaultOn: true,
		order: 50
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { fmtDuration } from '$lib/utils/route_eta.js';
	import { fmtKm, movingStreak } from '$lib/utils/pulseCurves';
	import { cellsFor } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const cells = $derived(cellsFor(ctx.days, ctx.byDay));
	const closedCells = $derived(
		ctx.days.map((d, i) => ({ d, c: cells[i] })).filter((x) => x.d !== ctx.todayLabel)
	);
	const rangeTotals = $derived({
		km: closedCells.reduce((a, x) => a + (x.c?.distanceM ?? 0), 0) / 1000,
		active: closedCells.filter((x) => (x.c?.trips ?? 0) > 0).length,
		days: closedCells.length,
		trips: closedCells.reduce((a, x) => a + (x.c?.trips ?? 0), 0),
		movingS: closedCells.reduce((a, x) => a + (x.c?.movingS ?? 0), 0)
	});
	const perDay = $derived({
		km: closedCells.map((x) => (x.c ? x.c.distanceM : null)),
		trips: closedCells.map((x) => (x.c ? x.c.trips : null)),
		moving: closedCells.map((x) => (x.c ? x.c.movingS : null))
	});
	/** Tallest day of a row; a day with no row (null) draws nothing. */
	const peak = (v: (number | null)[]) => Math.max(1, ...v.map((x) => x ?? 0));
	const streak = $derived(movingStreak(cells.map((c) => c?.trips ?? 0)));
	/** Only once the device's days are read: before that, no drive is not known. */
	const quiet = $derived(ctx.detail !== null && rangeTotals.active === 0);
</script>

<section class="card">
	<div class="card-head"><h3>last {rangeTotals.days} full days</h3></div>
	{#if quiet}
		<p class="hint">No drives in the last {rangeTotals.days} full days.</p>
	{:else}
		<div class="grid2">
			<div class="stat">
				<span>distance</span><b>{fmtKm(rangeTotals.km)} km</b>
				{@render spark(perDay.km)}
			</div>
			<div class="stat">
				<span>days moving</span><b>{rangeTotals.active} / {rangeTotals.days}</b>
				<div class="squares" role="img" aria-label="Days with a drive">
					{#each closedCells as x (x.d)}
						<i class:on={(x.c?.trips ?? 0) > 0} title={x.d}></i>
					{/each}
				</div>
			</div>
			<div class="stat">
				<span>trips</span><b>{rangeTotals.trips}</b>
				{@render spark(perDay.trips)}
			</div>
			<div class="stat">
				<span>moving</span><b>{fmtDuration(rangeTotals.movingS)}</b>
				{@render spark(perDay.moving)}
			</div>
			<div class="stat">
				<span>per active day</span><b
					>{fmtKm(rangeTotals.active ? rangeTotals.km / rangeTotals.active : 0)} km</b
				>
			</div>
			{#if streak >= 2}
				<div class="stat streak" class:hot={streak >= 3}>
					<span>streak</span><b
						><span class="material-icons">local_fire_department</span>{streak} days</b
					>
				</div>
			{/if}
		</div>
	{/if}
</section>

{#snippet spark(v: (number | null)[])}
	{@const top = peak(v)}
	<div class="spark" aria-hidden="true">
		{#each v as x, i (i)}
			<i style:height={x === null ? '0' : x > 0 ? `${Math.max(8, (x / top) * 100)}%` : '1px'}></i>
		{/each}
	</div>
{/snippet}

<style>
	.spark {
		display: flex;
		align-items: flex-end;
		gap: 1px;
		height: 16px;
		margin-top: 3px;
		border-bottom: 1px solid var(--km-border);
	}
	.spark i {
		flex: 1;
		min-width: 1px;
		background: var(--km-primary);
	}
	.squares {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		margin-top: 3px;
	}
	.squares i {
		box-sizing: border-box;
		width: 8px;
		height: 8px;
		border: 1px solid var(--km-border-strong);
	}
	.squares i.on {
		background: var(--km-primary);
		border-color: var(--km-primary);
	}
	.grid2 {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}
	/* No hole beside an odd last tile. */
	.stat:last-child:nth-child(odd) {
		grid-column: 1 / -1;
	}
	.streak .material-icons {
		color: var(--km-text-faint-3);
		font-size: 18px;
	}
	.streak.hot .material-icons {
		color: var(--km-orange);
	}
</style>
