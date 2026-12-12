<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'range-totals',
		title: 'Full days',
		description:
			'Distance, days moving, trips, moving time and streak over the range, today left out.',
		area: 'side',
		needs: [],
		defaultOn: true,
		order: 10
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
		active: closedCells.filter((x) => (x.c?.distanceM ?? 0) > 0).length,
		days: closedCells.length,
		trips: closedCells.reduce((a, x) => a + (x.c?.trips ?? 0), 0),
		movingS: closedCells.reduce((a, x) => a + (x.c?.movingS ?? 0), 0)
	});
	const streak = $derived(movingStreak(cells.map((c) => c?.distanceM ?? 0)));
</script>

<section class="card">
	<div class="card-head"><h3>last {rangeTotals.days} full days</h3></div>
	<div class="grid2">
		<div class="stat"><span>distance</span><b>{fmtKm(rangeTotals.km)} km</b></div>
		<div class="stat">
			<span>days moving</span><b>{rangeTotals.active} / {rangeTotals.days}</b>
		</div>
		<div class="stat"><span>trips</span><b>{rangeTotals.trips}</b></div>
		<div class="stat"><span>moving</span><b>{fmtDuration(rangeTotals.movingS)}</b></div>
		<div class="stat">
			<span>per active day</span><b
				>{fmtKm(rangeTotals.active ? rangeTotals.km / rangeTotals.active : 0)} km</b
			>
		</div>
		<div class="stat streak" class:hot={streak >= 3}>
			<span>streak</span><b
				><span class="material-icons">local_fire_department</span>{streak}
				{streak === 1 ? 'day' : 'days'}</b
			>
		</div>
	</div>
</section>

<style>
	.grid2 {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}
	.streak .material-icons {
		color: #666;
		font-size: 18px;
	}
	.streak.hot .material-icons {
		color: #fb923c;
	}
</style>
