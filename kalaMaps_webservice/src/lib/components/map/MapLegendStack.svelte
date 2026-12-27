<!--
  The map's colour scales, one card each, from mapLegend.ts: the only place a
  scale is drawn. Bottom left, clear of the sidebar column on desktop
  (MapShell's rule), of the BottomMenu on a phone. Click-through.
-->
<script lang="ts">
	import { fade } from 'svelte/transition';
	import { flip } from 'svelte/animate';
	import { FADE } from '$lib/utils/fade';
	import { legends } from '$lib/utils/mapLegend';
</script>

{#if $legends.length}
	<div class="legend-stack" data-testid="legend-stack">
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
				<div class="lg-bar" style:background={lg.gradient}></div>
				<div class="lg-labels"><span>{lg.minLabel}</span><span>{lg.maxLabel}</span></div>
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
			left: calc(var(--sidebar-width, 400px) + 10px);
			bottom: 64px;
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
		color: var(--km-primary);
	}
	.lg-measure {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 10px;
		color: var(--km-text-muted);
	}
	.lg-bar {
		height: 8px;
		margin-top: 3px;
		border-radius: 3px;
	}
	.lg-note {
		font-size: 10px;
		line-height: 13px;
		color: var(--km-text-muted);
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
