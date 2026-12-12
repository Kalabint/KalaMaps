<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'routine-score',
		title: 'Routine',
		description: 'How much of the last 7 days was logged against the usual share.',
		area: 'side',
		needs: ['routine'],
		defaultOn: true,
		order: 50
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { pct } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>routine · 7 d</h3>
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
