<script lang="ts">
	import { onMount, onDestroy, createEventDispatcher } from 'svelte';
	import { scaleLinear } from 'd3-scale';
	import { followDevice } from '$lib/stores/shared';
	import { isMobile } from '$lib/stores/ui';
	import { createLiveFeed, sharedFlyBy } from '$lib/utils/liveFollow';
	import { NO_TRACK, NOT_MOVING } from '$lib/utils/flybyCorridor';
	import { cellsFrom } from '$lib/utils/liveDelta';
	import {
		deltaLabel,
		qualityIsFallback,
		qualityLabel,
		routeStrip,
		stripStats,
		type BandPoint,
		type KmPoint
	} from '$lib/utils/mapRouteStrip';
	import { STATS_TOOLS } from '$lib/components/stats/tools';

	const dispatch = createEventDispatcher<{ hide: void }>();

	// The same engine as Route analysis and Live delta: on the map nothing else feeds
	// it, so this strip starts the feed on mount and stops it on destroy.
	const fly = sharedFlyBy();
	const feed = createLiveFeed(fly, { statsBody: stripStats });
	const tool = STATS_TOOLS.find((t) => t.href === '/statistics/route-analysis')!;

	let isTransparent = false;
	const toggleTransparency = () => (isTransparent = !isTransparent);
	// The parent owns visibility (the `fupostaVisible` store): the strip only asks.
	const hideComponent = () => dispatch('hide');

	let stopFeed = () => {};
	onMount(() => {
		stopFeed = feed.start();
	});
	onDestroy(() => stopFeed());

	const WIDTH = 300;
	const HEIGHT = 90;
	const PLOT = { left: 26, right: 294, top: 22, bottom: 72 };

	let cellsOf: unknown = null;
	let cells: ReturnType<typeof cellsFrom> = [];
	$: if ($fly.positions !== cellsOf) {
		cellsOf = $fly.positions;
		cells = cellsFrom($fly.positions, $fly.edges);
	}
	$: strip = routeStrip($fly, cells);
	$: label = deltaLabel(strip.deltaS);
	$: x = scaleLinear().domain([strip.fromKm, strip.toKm]).range([PLOT.left, PLOT.right]);
	$: y = scaleLinear().domain([strip.lo, strip.hi]).range([PLOT.bottom, PLOT.top]);

	const line = (pts: KmPoint[]) =>
		pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.km).toFixed(1)},${y(p.kmh).toFixed(1)}`).join('');
	const bandArea = (run: BandPoint[], hi: 'p75' | 'p95', lo: 'p25' | 'p05') =>
		line(run.map((p) => ({ km: p.km, kmh: p[hi] }))) +
		[...run]
			.reverse()
			.map((p) => `L${x(p.km).toFixed(1)},${y(p[lo]).toFixed(1)}`)
			.join('') +
		'Z';
	const median = (run: BandPoint[]) => line(run.map((p) => ({ km: p.km, kmh: p.p50 })));

	$: parked = $fly.error === NOT_MOVING;
	$: short = $fly.error === NO_TRACK;
	$: hasTrail = $fly.trail.length > 0;
	$: quality = qualityLabel(strip.quality);
	$: fallback = qualityIsFallback(strip.quality);
	$: lost = (strip.deltaS ?? 0) >= 1;
	$: won = (strip.deltaS ?? 0) <= -1;
</script>

{#if $followDevice}
	<div
		class="strip"
		class:transparent={isTransparent}
		class:mobile={$isMobile}
		role="button"
		tabindex="0"
		on:click={toggleTransparency}
		on:dblclick|stopPropagation={hideComponent}
		on:keydown={(e) => {
			if (e.key === 'Enter' || e.key === ' ') toggleTransparency();
		}}
	>
		{#if parked}
			<p class="muted">{NOT_MOVING}</p>
		{:else if short}
			<p class="muted">{NO_TRACK}</p>
		{:else if !hasTrail}
			<p class="muted">waiting for the first fix</p>
		{:else}
			<svg viewBox="0 0 {WIDTH} {HEIGHT}" data-testid="route-strip">
				{#each strip.ticks as g (g)}
					<line class="grid" x1={PLOT.left} x2={PLOT.right} y1={y(g)} y2={y(g)} />
					<text class="axis" x={PLOT.left - 3} y={y(g) + 3} text-anchor="end">{g}</text>
				{/each}

				{#each strip.band as run, i (i)}
					<path class="band wide" d={bandArea(run, 'p95', 'p05')} />
					<path class="band" d={bandArea(run, 'p75', 'p25')} />
					<path class="median" d={median(run)} />
				{/each}
				{#if strip.predicted.length > 1}
					<path class="predicted" d={line(strip.predicted)} />
				{/if}
				{#if strip.own.length > 1}
					<path class="own" d={line(strip.own)} />
				{/if}
				<line class="now" x1={x(strip.nowKm)} x2={x(strip.nowKm)} y1={PLOT.top} y2={PLOT.bottom} />

				<text x={PLOT.left} y="14"
					>{#if label}<tspan class="delta" class:lost class:won>{label}</tspan>{/if}<tspan
						class="speed"
						dx={label ? 8 : 0}>{Math.round($fly.speedKmh)} km/h</tspan
					></text
				>
				{#if quality}
					<text class="quality" class:fallback x={PLOT.right - 20} y="14" text-anchor="end"
						>{quality}</text
					>
				{/if}
				<text class="axis" x={PLOT.left} y="86">500 m back</text>
				<text class="axis" x={x(strip.nowKm)} y="86" text-anchor="middle">now</text>
				<text class="axis" x={PLOT.right} y="86" text-anchor="end">1 km ahead</text>
			</svg>
		{/if}
		<!-- A link inside the toggling card: its clicks and keys are its own. -->
		<a
			class="open material-icons"
			href={tool.href}
			title={tool.name}
			aria-label={tool.name}
			on:click|stopPropagation
			on:dblclick|stopPropagation
			on:keydown|stopPropagation>{tool.icon}</a
		>
	</div>
{/if}

<style>
	.strip {
		position: absolute;
		top: 30px;
		right: 60px;
		background: var(--km-paper);
		border-radius: 8px;
		box-shadow: 0 2px 10px var(--km-paper-shadow-20);
		padding: 5px;
		min-width: 300px;
		max-width: 300px;
		z-index: 100;
	}

	.mobile {
		top: 80px;
	}

	.transparent {
		background: var(--km-paper-veil-50);
		box-shadow: none;
	}

	svg {
		display: block;
		width: 100%;
		height: auto;
	}

	.muted {
		margin: 0;
		padding: 6px 24px 6px 4px;
		font-size: 12px;
		color: var(--km-paper-note);
	}

	.open {
		position: absolute;
		top: 4px;
		right: 4px;
		font-size: 18px;
		color: var(--km-paper-icon);
		text-decoration: none;
	}

	.open:hover {
		color: var(--km-paper-ink);
	}

	.grid {
		stroke: var(--km-paper-grid);
		stroke-width: 1;
	}

	.axis {
		font-size: 9px;
		fill: var(--km-paper-axis);
	}

	.band {
		fill: var(--km-paper-band);
	}

	.band.wide {
		fill: var(--km-paper-band-wide);
	}

	.median {
		fill: none;
		stroke: var(--km-paper-median);
		stroke-width: 1;
	}

	.own {
		fill: none;
		stroke: var(--km-paper-own);
		stroke-width: 2;
		stroke-linejoin: round;
	}

	.predicted {
		fill: none;
		stroke: var(--km-paper-own);
		stroke-width: 1.5;
		stroke-dasharray: 4 3;
	}

	.now {
		stroke: var(--km-paper-now);
		stroke-width: 1;
	}

	.delta {
		font-size: 12px;
		font-weight: 600;
		fill: var(--km-paper-delta);
	}

	.delta.lost {
		fill: var(--km-paper-lost);
	}

	.delta.won {
		fill: var(--km-paper-won);
	}

	.speed {
		font-size: 11px;
		fill: var(--km-paper-ink);
	}

	.quality {
		font-size: 9px;
		fill: var(--km-paper-note);
	}

	.quality.fallback {
		fill: var(--km-paper-grid-note);
	}
</style>
