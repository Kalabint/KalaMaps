<!--
  The Heatmap overlay's controls: the block loading line and,
  under `vite dev` only, the tuning and debug panel (filter, raster, per-zoom
  table, cache and timing stats). Every line keeps its height, so one coming,
  going or wrapping does not move the panel.
-->
<script lang="ts">
	import { RAMPS } from '$lib/utils/heatColor';
	import {
		HEAT_ANCHORS,
		HEAT_TUNING,
		type HeatStatus,
		type HeatTuning
	} from '$lib/utils/heatLayer';
	import type { HeatSettings } from '$lib/utils/heatGrid';

	let {
		settings = $bindable(),
		status = null
	}: { settings: HeatTuning; status?: HeatStatus | null } = $props();

	let pending = $derived(status ? status.loading + status.queued : 0);
</script>

{#snippet slider(
	label: string,
	key: keyof HeatSettings | 'dim',
	min: number,
	max: number,
	step: number
)}
	<label>
		<span>{label}</span>
		<input type="range" {min} {max} {step} bind:value={settings[key]} />
		<b>{settings[key]}</b>
	</label>
{/snippet}

<div class="heat-controls">
	<div class="status-row" class:idle={pending === 0}>Loading {pending} blocks</div>
	<span class="fhint">Heat is how many of your tracks cross each pixel.</span>
</div>
{#if import.meta.env.DEV}
	<div class="lh">
		<div class="lh-title">Filter</div>
		{@render slider('gap s', 'maxGapS', 5, 600, 5)}
		{@render slider('max km/h', 'maxKmh', 20, 1000, 10)}
		{@render slider('max step x', 'stepX', 1, 20, 1)}
		{@render slider('stop m/s', 'stopMs', 0, 3, 0.1)}
		{@render slider('stop win s', 'stopWinS', 10, 600, 10)}
		{@render slider('stop r m', 'stopR', 0, 200, 5)}
		<div class="lh-title">Raster</div>
		{@render slider('jitter m', 'jitterM', 0, 10, 0.5)}
		<label>
			<span>ramp</span>
			<select class="km-select" bind:value={settings.ramp}>
				{#each RAMPS as r (r)}
					<option value={r}>{r}</option>
				{/each}
			</select>
			<b></b>
		</label>
		{@render slider('dim', 'dim', 0, 1, 0.05)}
		<div class="lh-title">
			Per raster zoom (on screen: z{status?.rz ?? '–'}{status?.mapZoom == null
				? ''
				: ` · map zoom ${status.mapZoom.toFixed(2)}`})
		</div>
		<div class="zt">
			<span class="zt-h">z</span>
			<span class="zt-h" title="Target fix spacing on the raster; picks the tier">step px</span>
			<span class="zt-h" title="Box-blur radius">kernel px</span>
			<span class="zt-h" title="A line is 2 x this + 1 px wide">half-width px</span>
			{#each HEAT_ANCHORS as zr, i (zr)}
				<span class="zt-z" class:cur={status?.rz === zr}>{zr}</span>
				<input type="number" min="0.1" max="16" step="0.1" bind:value={settings.stepPx[i]} />
				<input type="number" min="0" max="20" step="0.1" bind:value={settings.kernel[i]} />
				<input type="number" min="0" max="16" step="0.1" bind:value={settings.width[i]} />
			{/each}
		</div>
		<div class="lh-actions">
			<button onclick={() => navigator.clipboard.writeText(JSON.stringify(settings))}
				>Copy values</button
			>
			<button onclick={() => (settings = structuredClone(HEAT_TUNING))}>Reset</button>
		</div>
		{#if status}
			<div class="lh-stat">
				{status.cached} blocks cached ({status.mb} MB) · {status.loading} loading · {status.queued} queued
			</div>
			<div class="lh-stat">{status.tiles} tiles, last {status.tileMs} ms</div>
			<div class="lh-stat">
				last block {status.last
					? `${status.lastMs} ms (db ${status.last.dbMs} · decode ${status.last.decodeMs} · raster ${status.last.rasterMs})`
					: '–'}
			</div>
			<div class="lh-stat">
				{status.last
					? `${status.last.rows.toLocaleString()} rows · margin ${status.last.marginPx} px`
					: '–'}
			</div>
		{/if}
	</div>
{/if}

<style>
	.heat-controls {
		display: flex;
		flex-direction: column;
		gap: 4px;
		color: var(--km-text-2);
		font-size: 12px;
	}
	.status-row {
		font-size: 12px;
		color: var(--km-text-5);
	}
	.status-row.idle {
		visibility: hidden;
	}
	.fhint {
		font-size: 12px;
		color: var(--km-text-5);
	}
	.lh {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding-top: 10px;
		margin-top: 8px;
		border-top: 1px solid var(--km-border-field);
	}
	.lh-title {
		color: var(--km-text-muted);
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	label {
		display: grid;
		grid-template-columns: 70px 1fr 48px;
		align-items: center;
		gap: 8px;
	}
	b {
		color: var(--km-text-strong);
		font-weight: 600;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.zt {
		display: grid;
		grid-template-columns: 28px repeat(3, 1fr);
		gap: 2px 6px;
		align-items: center;
		font-variant-numeric: tabular-nums;
	}
	.zt-h {
		color: var(--km-text-muted);
		font-size: 11px;
	}
	.zt-z {
		color: var(--km-text-muted);
		text-align: right;
	}
	.zt-z.cur {
		color: var(--km-text-strong);
		font-weight: 600;
	}
	.zt input {
		width: 100%;
		min-width: 0;
		padding: 1px 4px;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border-field);
		border-radius: 3px;
		color: var(--km-text-strong);
		font-size: 12px;
	}
	.lh-actions {
		display: flex;
		gap: 6px;
		margin-top: 4px;
	}
	.lh-actions button {
		flex: 1 1 0;
		padding: 4px 6px;
		background: transparent;
		border: 1px solid var(--km-border-loud);
		border-radius: 4px;
		color: var(--km-text-strong);
		font-size: 12px;
		cursor: pointer;
	}
	.lh-stat {
		color: var(--km-text-5);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
