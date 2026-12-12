<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'routine-blocks',
		title: 'By time of day',
		description: 'The routine score for each block of the day.',
		area: 'side',
		needs: ['routine'],
		defaultOn: true,
		order: 60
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
		<div class="card-head"><h3>by time of day</h3></div>
		<div class="kv">
			{#each rt.blocks as b (b.from)}
				<span>{b.from}–{b.to}</span>
				<b>{b.score === null ? '—' : pct(b.score)}</b>
				<small>{b.score === null ? 'few hours' : `${b.hoursW}/${b.possible} h`}</small>
			{/each}
		</div>
	</section>
{/if}
