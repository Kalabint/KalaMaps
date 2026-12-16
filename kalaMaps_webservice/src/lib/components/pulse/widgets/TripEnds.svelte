<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'trip-ends',
		title: 'Trip ends',
		description: 'How many trips ended at a known place, and the top places.',
		needs: ['routine'],
		defaultOn: true,
		order: 120
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import HBar from '../HBar.svelte';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>trip ends</h3>
			{#if rt.ends}<span class="muted">{rt.ends.known} known places</span>{/if}
		</div>
		{#if rt.ends}
			<div class="explore-row">
				<b>{rt.ends.endsKnown} / {rt.ends.tripsW}</b>
				<span class="cmp">ended at a known place</span>
			</div>
			<div class="share-bar" role="img" aria-label="Trips that ended at a known place">
				{#if rt.ends.tripsW > 0}
					<i style:width="{(rt.ends.endsKnown / rt.ends.tripsW) * 100}%" style:background="#3b82f6"
					></i>
				{/if}
			</div>
			<div class="chart-key">
				<span><i style="background:#3b82f6"></i>known place <small>{rt.ends.endsKnown}</small></span
				>
				<span
					><i style="background:#2a2a2a;border:1px solid #444;box-sizing:border-box"></i>elsewhere
					<small>{rt.ends.tripsW - rt.ends.endsKnown}</small></span
				>
			</div>
			{#if rt.ends.top.length}
				{@const peak = Math.max(1, ...rt.ends.top)}
				<div class="chart-cap">top places · ends per place</div>
				<div class="bars">
					{#each rt.ends.top as n, i (i)}
						<HBar label="#{i + 1}" f={n / peak} text={n} labelW={24} valueW={32} />
					{/each}
				</div>
			{/if}
		{:else}
			<div class="explore-row">
				<b>—</b><span class="cmp">no usual places yet</span>
			</div>
		{/if}
	</section>
{/if}

<style>
	.share-bar i {
		display: block;
		height: 100%;
	}
	.bars {
		display: flex;
		flex-direction: column;
		gap: 3px;
		margin-top: 4px;
	}
</style>
