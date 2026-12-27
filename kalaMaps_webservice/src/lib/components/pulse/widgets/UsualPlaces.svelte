<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'usual-places',
		title: 'Usual places',
		description: 'How many of the usual places were visited, and the share of the top two.',
		needs: ['routine'],
		defaultOn: false,
		order: 130
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { pct } from '../helpers';
	import type { PulseWidgetCtx } from '../types';
	import { cellToLatLng } from 'h3-js';
	import { places } from '$lib/stores/places';
	import { placeAt } from '$lib/utils/places';

	function nameOf(cell: string): string | undefined {
		const [lat, lon] = cellToLatLng(BigInt(cell).toString(16));
		return placeAt($places, lat, lon)?.name;
	}

	let { ctx }: { ctx: PulseWidgetCtx } = $props();
</script>

{#if ctx.routine?.places}
	{@const pl = ctx.routine.places}
	{@const top = pl.top.slice(0, 2)}
	{@const parts = [
		...top.map((share, i) => ({
			label: nameOf(pl.topCells[i]) ?? `place ${i + 1}`,
			share,
			tone: i ? 'var(--km-primary-hi)' : 'var(--km-primary-strong)'
		})),
		{
			label: 'rest',
			share: Math.max(0, 1 - top.reduce((a, b) => a + b, 0)),
			tone: 'var(--km-surface-strong)'
		}
	]}
	<section class="card">
		<div class="card-head">
			<h3>usual places</h3>
			<span class="muted">90% of the time</span>
		</div>
		<div class="explore-row">
			<b>{pl.visited} / {pl.size}</b>
			<span class="cmp">visited</span>
		</div>
		<div class="share-bar" role="img" aria-label="Share of time at the top two places">
			{#each parts as p, i (i)}
				<i style:width="{p.share * 100}%" style:background={p.tone}></i>
			{/each}
		</div>
		<div class="chart-key">
			{#each parts as p, i (i)}
				<span><i style:background={p.tone}></i>{p.label} <small>{pct(p.share)}</small></span>
			{/each}
		</div>
	</section>
{/if}

<style>
	.share-bar i {
		display: block;
		height: 100%;
	}
</style>
