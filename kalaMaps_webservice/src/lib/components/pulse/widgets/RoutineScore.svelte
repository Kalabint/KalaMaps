<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'routine-score',
		title: 'Routine',
		description: 'How much of the chosen range was logged against the usual share.',
		needs: ['routine'],
		defaultOn: true,
		order: 90
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { pct, rangeLabel } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>routine · {rangeLabel(ctx.range)}</h3>
			<span class="muted">{rt.routine.hoursW} h logged</span>
		</div>
		<div class="explore-row">
			{#if rt.routine.score !== null}
				<b>{pct(rt.routine.score)}</b>
				{#if rt.routine.range}
					<span class="cmp">
						usual {pct(rt.routine.range.min)}–{pct(rt.routine.range.max)}, median {pct(
							rt.routine.range.median
						)}
					</span>
				{/if}
			{:else}
				<b>—</b><span class="cmp">few hours logged</span>
			{/if}
		</div>
	</section>
{/if}
