<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import {
		windrosePetals,
		petalPath,
		fmtDwell,
		WINDROSE_SPEED_CMAX,
		type CellScalars,
		type DirBin
	} from '$lib/components/insights/cellInspector';
	import { turboHex } from '$lib/utils/colormap';

	// One inspected cell: scalars come free with the picked tile datum; the
	// windrose arrives async ('loading') or not at all ('unavailable' — no
	// direction rollup at this cell's resolution).
	export let title: string;
	export let scalars: CellScalars;
	export let dirBins: DirBin[] | 'loading' | 'unavailable' | null = null;
	export let pinned = false;

	const dispatch = createEventDispatcher();

	const SIZE = 148;
	const C = SIZE / 2;
	const R_MAX = C - 10;
	const R_INNER = 4;

	$: petals = Array.isArray(dirBins) && dirBins.length > 0 ? windrosePetals(dirBins) : [];

	const fmt = (v: number | null | undefined, unit = '', digits = 0): string =>
		v == null ? '—' : `${v.toFixed(digits)}${unit}`;
	const pct = (v: number | null | undefined): string =>
		v == null ? '—' : `${(v * 100).toFixed(1)}%`;
</script>

<div class="cell-card" class:pinned>
	<div class="card-head">
		<span class="card-title">{title}</span>
		<span class="cell-id" title={scalars.h3_index}>{scalars.h3_index}</span>
		{#if pinned}
			<button class="close-btn" aria-label="Unpin cell" on:click={() => dispatch('close')}>
				<span class="material-icons">close</span>
			</button>
		{/if}
	</div>

	<div class="scalar-grid">
		<span class="k">fixes</span><span class="v">{fmt(scalars.n)}</span>
		<span class="k">mean</span><span class="v">{fmt(scalars.mean_speed, ' km/h', 1)}</span>
		<span class="k">p10 / p50 / p90</span>
		<span class="v">{fmt(scalars.p10)} / {fmt(scalars.p50)} / {fmt(scalars.p90)} km/h</span>
		<span class="k">occupancy</span><span class="v">{fmtDwell(scalars.occ)}</span>
		<span class="k">brake / accel</span>
		<span class="v">{pct(scalars.brake_share)} / {pct(scalars.accel_share)}</span>
	</div>

	{#if dirBins === 'loading'}
		<div class="rose-note">loading directions…</div>
	{:else if dirBins === 'unavailable'}
		<div class="rose-note">direction data at closer zoom</div>
	{:else if Array.isArray(dirBins) && petals.length > 0}
		<svg
			class="windrose"
			viewBox="0 0 {SIZE} {SIZE}"
			width={SIZE}
			height={SIZE}
			role="img"
			aria-label="Direction windrose"
		>
			{#each [1 / 3, 2 / 3, 1] as ring (ring)}
				<circle cx={C} cy={C} r={R_MAX * ring} class="ring" />
			{/each}
			{#each petals as p (p.startAngle)}
				{#if p.radius > 0}
					<!-- theme-lint: data colour (edge between the speed-coloured petals) -->
					<path
						d={petalPath(
							C,
							C,
							R_INNER,
							R_INNER + (R_MAX - R_INNER) * p.radius,
							p.startAngle,
							p.endAngle
						)}
						fill={p.color}
						fill-opacity="0.85"
						stroke="rgba(0,0,0,0.35)"
						stroke-width="0.5"
					>
						<title>{p.meanSpeed == null ? '—' : `${p.meanSpeed} km/h`} · {fmtDwell(p.t)}</title>
					</path>
				{/if}
			{/each}
			<text x={C} y={9} class="north">N</text>
		</svg>
		<div class="rose-legend">
			<span>petal = dwell</span>
			<span class="swatch-row">
				0
				{#each [0.17, 0.33, 0.5, 0.67, 0.83, 1] as s (s)}
					<i style="background:{turboHex(s)}"></i>
				{/each}
				{WINDROSE_SPEED_CMAX}+ km/h
			</span>
		</div>
	{:else if Array.isArray(dirBins)}
		<div class="rose-note">no direction data</div>
	{/if}
</div>

<style>
	/* Glass card, same family as RouteInfoPanel */
	.cell-card {
		pointer-events: auto;
		/* Wider than 200 px where a row's figures and label need it. */
		width: max-content;
		min-width: 200px;
		box-sizing: content-box;
		background: var(--km-glass);
		backdrop-filter: blur(6px);
		border-radius: 10px;
		box-shadow: 0 4px 16px var(--km-shadow-40);
		color: var(--km-text);
		padding: 8px 10px 10px;
		font-size: 12px;
	}
	.cell-card:not(.pinned) {
		opacity: 0.92;
	}
	.card-head {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 6px;
	}
	.card-title {
		font-weight: 600;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--km-accent);
	}
	.pinned .card-title {
		color: var(--km-warn-gold);
	}
	.cell-id {
		margin-left: auto;
		font-family: monospace;
		font-size: 10px;
		color: var(--km-text-faint);
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 90px;
		white-space: nowrap;
	}
	.close-btn {
		background: none;
		border: none;
		color: var(--km-text-5);
		cursor: pointer;
		padding: 0;
		line-height: 0;
	}
	.close-btn:hover {
		color: var(--km-text-strong);
	}
	.close-btn .material-icons {
		font-size: 16px;
	}
	.scalar-grid {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 2px 8px;
	}
	/* A value never wraps away from its unit. */
	.k,
	.v {
		white-space: nowrap;
	}
	.k {
		color: var(--km-text-muted);
	}
	.v {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.windrose {
		display: block;
		margin: 6px auto 0;
	}
	.ring {
		fill: none;
		stroke: var(--km-tint-10);
		stroke-width: 1;
	}
	.north {
		fill: var(--km-text-muted);
		font-size: 8px;
		text-anchor: middle;
	}
	.rose-note {
		margin-top: 8px;
		text-align: center;
		color: var(--km-text-faint);
		font-style: italic;
	}
	.rose-legend {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-top: 4px;
		font-size: 10px;
		color: var(--km-text-muted);
	}
	.swatch-row {
		display: inline-flex;
		align-items: center;
		gap: 1px;
	}
	.swatch-row i {
		width: 8px;
		height: 8px;
		display: inline-block;
	}
</style>
