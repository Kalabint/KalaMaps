<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'routine-blocks',
		title: 'By time of day',
		description: 'The routine score for each block of the day.',
		needs: ['routine'],
		defaultOn: true,
		order: 100
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { pct } from '../helpers';
	import HBar from '../HBar.svelte';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head"><h3>by time of day</h3></div>
		<div class="bars">
			{#each rt.blocks as b (b.from)}
				<HBar
					label="{b.from}–{b.to} h"
					f={b.score}
					text={b.score === null ? 'few hours' : pct(b.score).replace('%', ' %')}
					sub={b.score === null ? '' : `${b.hoursW}/${b.possible} h`}
					valueW={44}
					subW={52}
				/>
			{/each}
		</div>
	</section>
{/if}

<style>
	.bars {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
</style>
