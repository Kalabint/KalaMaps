<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'explored',
		title: 'Explored',
		description: 'New map cells in the chosen range against the equally long window before.',
		needs: ['detail', 'cellDiscovery'],
		defaultOn: true,
		order: 80
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { rangeLabel } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const cd = $derived(ctx.detail?.cellDiscovery ?? null);
</script>

{#if cd}
	<section class="card explore">
		<div class="card-head">
			<h3>explored · {rangeLabel(ctx.range)}</h3>
			<span class="muted">{cd.totalEver.toLocaleString()} cells ever</span>
		</div>
		<div class="explore-row">
			<b>{cd.newRange}</b>
			<span>new cells</span>
			<span
				class="cmp"
				class:up={cd.newRange > cd.prevRange}
				class:down={cd.newRange < cd.prevRange}
			>
				{cd.newRange > cd.prevRange ? '▲' : cd.newRange < cd.prevRange ? '▼' : '='}
				{cd.prevRange} the {rangeLabel(ctx.range)} before
			</span>
		</div>
	</section>
{/if}

<style>
	.explore {
		background: linear-gradient(160deg, #1d2a20 0%, #222 60%);
		border-color: #2c5e38;
	}
</style>
