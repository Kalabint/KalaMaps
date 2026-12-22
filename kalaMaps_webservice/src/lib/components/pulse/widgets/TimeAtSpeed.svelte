<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'time-at-speed',
		title: 'Time at speed',
		description: 'Share of the range spent in each speed band.',
		needs: ['detail', 'speedBands'],
		defaultOn: true,
		order: 70
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { fmtDuration } from '$lib/utils/route_eta.js';
	import { SPEED_BANDS, speedBandColor } from '$lib/utils/speedBands';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const bands = $derived(ctx.detail?.speedBands ?? []);
	const bandTotal = $derived(bands.reduce((a, b) => a + b.seconds, 0));
	function bandCss(label: string): string {
		const band = SPEED_BANDS.find((b) => b.label === label);
		if (!band) return 'var(--km-primary)';
		const [r, g, b] = speedBandColor(band);
		// theme-lint: data colour (speed scale)
		return `rgb(${r}, ${g}, ${b})`;
	}
</script>

{#if ctx.detail && bandTotal > 0}
	<section class="card">
		<div class="card-head"><h3>time at speed · km/h</h3></div>
		<div class="bandbar">
			{#each bands as b (b.label)}
				{#if b.seconds > 0}
					<div
						style:width="{(b.seconds / bandTotal) * 100}%"
						style:background={bandCss(b.label)}
						title="{b.label} km/h: {fmtDuration(b.seconds)}"
					></div>
				{/if}
			{/each}
		</div>
		<div class="legend">
			{#each bands as b (b.label)}
				<span
					><i style:background={bandCss(b.label)}></i>{b.label}
					<small>{Math.round((b.seconds / bandTotal) * 100)}%</small></span
				>
			{/each}
		</div>
	</section>
{/if}

<style>
	.bandbar {
		display: flex;
		height: 14px;
		background: var(--km-surface-deep);
		border-radius: 5px;
		overflow: hidden;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 10px;
		margin-top: 6px;
		color: var(--km-text-4);
		font-size: 11px;
	}
	.legend span {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.legend i {
		width: 9px;
		height: 9px;
		border-radius: 2px;
	}
	.legend small {
		color: var(--km-text-faint-2);
	}
</style>
