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
		<div class="bullet" role="img" aria-label="Routine score against the usual range">
			{#if rt.routine.range}
				<i
					class="band"
					style:left="{rt.routine.range.min * 100}%"
					style:width="{(rt.routine.range.max - rt.routine.range.min) * 100}%"
				></i>
				<i class="med" style:left="{rt.routine.range.median * 100}%"></i>
			{/if}
			{#if rt.routine.score !== null}
				<i class="now" style:width="{rt.routine.score * 100}%"></i>
			{/if}
		</div>
		<div class="ends"><span>0 %</span><span>100 %</span></div>
	</section>
{/if}

<style>
	.bullet {
		position: relative;
		height: 16px;
		margin-top: 10px;
		background: var(--km-surface);
	}
	.bullet i {
		position: absolute;
		top: 0;
		bottom: 0;
	}
	.band {
		background: var(--km-surface-strong);
	}
	.med {
		width: 2px;
		margin-left: -1px;
		background: var(--km-text-muted);
	}
	.now {
		top: 5px !important;
		bottom: 5px !important;
		left: 0;
		background: var(--km-primary);
	}
	.ends {
		display: flex;
		justify-content: space-between;
		margin-top: 3px;
		color: var(--km-text-faint-2);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}
</style>
