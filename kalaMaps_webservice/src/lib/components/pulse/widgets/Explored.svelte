<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'explored',
		title: 'Explored',
		description: 'New map cells in the chosen range against the equally long window before.',
		needs: ['detail', 'cellDiscovery'],
		defaultOn: false,
		order: 80
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { rangeLabel } from '../helpers';
	import HBar from '../HBar.svelte';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const cd = $derived(ctx.detail?.cellDiscovery ?? null);
	const peak = $derived(Math.max(1, cd?.newRange ?? 0, cd?.prevRange ?? 0));
</script>

{#if cd}
	<section class="card">
		<div class="card-head">
			<h3>explored · {rangeLabel(ctx.range)}</h3>
			<span class="muted">{cd.totalEver.toLocaleString()} cells ever</span>
		</div>
		<div class="explore-row">
			<b>{cd.newRange}</b>
			<span>new cells</span>
			<span class="cmp">{cd.prevRange} the {rangeLabel(ctx.range)} before</span>
		</div>
		<div class="bars">
			<HBar label={rangeLabel(ctx.range)} f={cd.newRange / peak} text={cd.newRange} valueW={40} />
			<HBar
				label="before"
				f={cd.prevRange / peak}
				text={cd.prevRange}
				tone="var(--km-primary-hi)"
				valueW={40}
			/>
		</div>
	</section>
{/if}

<style>
	.bars {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-top: 8px;
	}
</style>
