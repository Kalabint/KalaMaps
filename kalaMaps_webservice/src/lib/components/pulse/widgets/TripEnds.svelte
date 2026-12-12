<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'trip-ends',
		title: 'Trip ends',
		description: 'How many trips ended at a known place, and the top places.',
		area: 'side',
		needs: ['routine'],
		defaultOn: true,
		order: 80
	};
</script>

<script lang="ts">
	import '../widgets.css';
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
			{#if rt.ends.top.length}
				<div class="kv two">
					<span>top places · ends per place</span><b>{rt.ends.top.join(' · ')}</b>
				</div>
			{/if}
		{:else}
			<div class="explore-row">
				<b>—</b><span class="cmp">no usual places yet</span>
			</div>
		{/if}
	</section>
{/if}
