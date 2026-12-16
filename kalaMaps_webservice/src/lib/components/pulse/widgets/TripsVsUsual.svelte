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
	import HBar from '../HBar.svelte';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const LENGTH_LABELS = ['<1', '1–3', '3–10', '10–30', '30–100', '100+'];
	/** binsW counts trips over the chosen range; binsB is per usual week (56 d / 8). */
	const scale = $derived(ctx.range / 7);
	const usualBins = $derived(ctx.routine?.trips.binsB?.map((v) => v * scale) ?? null);
	const peak = $derived(Math.max(1e-9, ...(ctx.routine?.trips.binsW ?? []), ...(usualBins ?? [])));
	const kmText = (x: number | null) => (x === null ? '—' : `${x.toFixed(1)} km`);
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>trips vs usual</h3>
			<span class="muted">{rangeLabel(ctx.range)}</span>
		</div>
		<div class="explore-row">
			<b>{rt.trips.countW}</b>
			{#if rt.trips.usualPerWeek !== null}
				<span class="cmp"
					>{(rt.trips.usualPerWeek * scale).toFixed(1)} usual{ctx.range === 7
						? ' per week'
						: ` in ${rangeLabel(ctx.range)}`}</span
				>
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
		<div class="chart-cap">trips by length · km</div>
		<div class="bars">
			{#each LENGTH_LABELS as l, i (l)}
				<div class="pair">
					<HBar label={l} f={rt.trips.binsW[i] / peak} text={rt.trips.binsW[i]} valueW={36} />
					{#if usualBins}
						<HBar
							f={usualBins[i] / peak}
							text={usualBins[i].toFixed(1)}
							tone="#93c5fd"
							valueW={36}
						/>
					{/if}
				</div>
			{/each}
		</div>
		<div class="chart-key">
			<span><i style="background:#3b82f6"></i>{rangeLabel(ctx.range)}</span>
			{#if usualBins}<span><i style="background:#93c5fd"></i>usual</span>{/if}
		</div>
	</section>
{/if}

<style>
	.bars {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 4px;
	}
	.pair {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}
</style>
