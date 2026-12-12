<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'usual-places',
		title: 'Usual places',
		description: 'How many of the usual places were visited, and the share of the top two.',
		area: 'side',
		needs: ['routine'],
		defaultOn: true,
		order: 90
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { pct } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();
</script>

{#if ctx.routine?.places}
	{@const pl = ctx.routine.places}
	<section class="card">
		<div class="card-head">
			<h3>usual places</h3>
			<span class="muted">90% of the time</span>
		</div>
		<div class="explore-row">
			<b>{pl.visited} / {pl.size}</b>
			<span class="cmp">visited</span>
		</div>
		<div class="kv two">
			<span>top two</span><b>{pl.top.map(pct).join(' · ')}</b>
		</div>
	</section>
{/if}
