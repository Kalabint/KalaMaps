<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'explored',
		title: 'Explored',
		description: 'New map cells this week against the week before.',
		area: 'side',
		needs: ['detail', 'cellDiscovery'],
		defaultOn: true,
		order: 40
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const cd = $derived(ctx.detail?.cellDiscovery ?? null);
</script>

{#if cd}
	<section class="card explore">
		<div class="card-head">
			<h3>explored · 7 d</h3>
			<span class="muted">{cd.totalEver.toLocaleString()} cells ever</span>
		</div>
		<div class="explore-row">
			<b>{cd.newThisWeek}</b>
			<span>new cells</span>
			<span
				class="cmp"
				class:up={cd.newThisWeek > cd.newLastWeek}
				class:down={cd.newThisWeek < cd.newLastWeek}
			>
				{cd.newThisWeek > cd.newLastWeek ? '▲' : cd.newThisWeek < cd.newLastWeek ? '▼' : '='}
				{cd.newLastWeek} the week before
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
