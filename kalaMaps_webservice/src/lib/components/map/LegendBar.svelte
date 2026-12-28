<!--
  One colour scale: the bar and its two ends. Without props it is the speed
  scale every speed-coloured line shares (colormap.ts).
-->
<script lang="ts">
	import { SPEED_SCALE_KMH, TURBO_GRADIENT } from '$lib/utils/colormap';

	export let gradient: string = TURBO_GRADIENT;
	export let minLabel = '0';
	export let maxLabel = `${SPEED_SCALE_KMH}+ km/h`;
</script>

<div class="lg-bar" style:background={gradient}></div>
<div class="lg-labels"><span>{minLabel}</span><span>{maxLabel}</span></div>

<style>
	.lg-bar {
		height: 8px;
		margin-top: 3px;
		border-radius: 3px;
	}
	.lg-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		line-height: 12px;
		color: var(--km-text-faint);
		margin-top: 1px;
	}
</style>
