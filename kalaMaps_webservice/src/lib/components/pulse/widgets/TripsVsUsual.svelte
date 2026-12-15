<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'trips-vs-usual',
		title: 'Trips vs usual',
		description: 'Trips of the chosen range against a usual week, by length.',
		needs: ['routine'],
		defaultOn: true,
		order: 110
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { rangeLabel } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const LENGTH_LABELS = ['<1', '1–3', '3–10', '10–30', '30–100', '100+'];
	const kmText = (x: number | null) => (x === null ? '—' : `${x.toFixed(1)} km`);
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>trips vs usual</h3>
			<span class="muted">per week</span>
		</div>
		<div class="explore-row">
			<b>{rt.trips.countW}</b>
			{#if rt.trips.usualPerWeek !== null}
				<span class="cmp">{rt.trips.usualPerWeek.toFixed(1)} usual</span>
			{:else}
				<span class="cmp">no usual yet</span>
			{/if}
		</div>
		<div class="kv two">
			<span>median</span>
			<b
				>{kmText(rt.trips.medianKmW)}
				{#if rt.trips.binsB}<small>vs {kmText(rt.trips.medianKmB)}</small>{/if}</b
			>
		</div>
		<div class="kv bins">
			<span></span>
			<b class="hd">{rangeLabel(ctx.range)}</b>
			{#if rt.trips.binsB}<small>usual / wk</small>{/if}
			{#each LENGTH_LABELS as l, i (l)}
				<span>{l} km</span>
				<b>{rt.trips.binsW[i]}</b>
				{#if rt.trips.binsB}<small>{rt.trips.binsB[i].toFixed(1)}</small>{/if}
			{/each}
		</div>
	</section>
{/if}
