<!--
  The map's colour scales, one card each, from mapLegend.ts: the only place a
  scale is drawn. Bottom left on a phone, over the BottomMenu; top left beside the
  sidebar column on desktop, where the bottom is the device card's. Click-through.
-->
<script lang="ts">
	import { noticeClear } from '$lib/notices/place';
	import { fade } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { FADE } from '$lib/utils/fade';
	import { legends } from '$lib/utils/mapLegend';
	import LegendBar from './LegendBar.svelte';
</script>

{#if $legends.length}
	<div class="legend-stack" data-testid="legend-stack" use:noticeClear>
		{#each $legends as lg (lg.id)}
			<div
				class="map-legend"
				data-legend={lg.id}
				title={lg.hint}
				transition:fade={{ duration: FADE.ms }}
				animate:flip={{ duration: FADE.ms }}
			>
				<div class="lg-title">
					{#if lg.icon}<span class="material-icons">{lg.icon}</span>{/if}
					<b>{lg.title}</b>
					<span class="lg-measure">{lg.measure}</span>
				</div>
				<LegendBar gradient={lg.gradient} minLabel={lg.minLabel} maxLabel={lg.maxLabel} />
				{#if lg.note}<div class="lg-note">{lg.note}</div>{/if}
			</div>
		{/each}
	</div>
{/if}

<style>
	.legend-stack {
		position: absolute;
		left: 10px;
		bottom: 100px;
		z-index: 2;
		width: 220px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		pointer-events: none;
	}
	@media (min-width: 1024px) {
		.legend-stack {
			left: calc(var(--km-column, 0px) + 10px);
			top: 30px;
			bottom: auto;
		}
	}
	/* Short of the route strip, top right. */
	@media (min-width: 1024px) and (max-width: 1265px) {
		.legend-stack {
			width: 200px;
		}
	}
	/* Under the scale where that stands at the top (MapShell). */
	@media (min-width: 1024px) and (max-width: 1109px) {
		:global(.map-container:has(> .gauges.live)) .legend-stack {
			top: 60px;
		}
	}
	@media (min-width: 1024px) {
		.legend-stack {
			transition: top var(--map-glide) ease;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.legend-stack {
			transition: none;
		}
	}
	.map-legend {
		padding: 4px 8px 5px;
		background: var(--km-glass-soft);
		border-radius: 4px;
		color: var(--km-text-2);
	}
	.lg-title {
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: 11px;
		line-height: 14px;
		white-space: nowrap;
	}
	.lg-title .material-icons {
		font-size: 13px;
		color: var(--km-accent);
	}
	.lg-measure {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 10px;
		color: var(--km-text-muted);
	}
	.lg-note {
		font-size: 10px;
		line-height: 13px;
		color: var(--km-text-muted);
	}
</style>
