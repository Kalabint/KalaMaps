<script lang="ts">
	import { onMount, onDestroy, createEventDispatcher } from 'svelte';
	import { scaleLinear } from 'd3-scale';
	import { followDevice } from '$lib/stores/shared';
	import { isMobile } from '$lib/stores/ui';
	import { pointRouteStats } from '$lib/stores/pointRoute';
	import { stripNode } from '$lib/stores/cardDismissed';
	import { deviceHref } from '$lib/utils/urlState';
	import { createLiveFeed, sharedFlyBy } from '$lib/utils/liveFollow';
	import { NO_TRACK, NOT_MOVING } from '$lib/utils/flybyCorridor';
	import { cellsFrom } from '$lib/utils/liveDelta';
	import {
		endLabels,
		gapKm,
		lagLabel,
		lagSeconds,
		qualityIsFallback,
		qualityLabel,
		routeStrip,
		stripStats,
		AHEAD_KM,
		type BandPoint,
		type KmPoint
	} from '$lib/utils/mapRouteStrip';
	import { STATS_TOOLS } from '$lib/components/stats/tools';
	import { fromLink } from '$lib/utils/mapRouteStrip';

	const dispatch = createEventDispatcher<{ hide: void }>();

	// The same engine as Route analysis and Live delta: on the map nothing else feeds
	// it, so this strip starts the feed on mount and stops it on destroy.
	const fly = sharedFlyBy();
	const feed = createLiveFeed(fly, { statsBody: stripStats });
	// Route analysis first, Live delta right of it: the strip's two ways on.
	const tools = ['/statistics/route-analysis', '/statistics/live-delta'].map(
		(href) => STATS_TOOLS.find((t) => t.href === href)!
	);

	let isTransparent = false;
	// A link inside the card navigates on its own; the card's toggles skip it.
	const toggleTransparency = (e: Event) => {
		if (!fromLink(e)) isTransparent = !isTransparent;
	};
	// The parent owns visibility (the `fupostaVisible` store): the strip only asks.
	const hideComponent = () => dispatch('hide');

	// The lag grows between fixes, so the wall clock is read on its own timer.
	let nowMs = Date.now();
	let stopFeed = () => {};
	let clock: ReturnType<typeof setInterval> | undefined;
	onMount(() => {
		stopFeed = feed.start();
		nowMs = Date.now();
		clock = setInterval(() => (nowMs = Date.now()), 1000);
	});
	onDestroy(() => {
		stopFeed();
		clearInterval(clock);
	});

	let stripEl: HTMLDivElement | undefined;
	$: stripNode.set(stripEl ?? null);
	onDestroy(() => stripNode.set(null));

	const WIDTH = 300;
	const HEIGHT = 100;
	const PLOT = { left: 10, right: 290, top: 32, bottom: 82 };
	// Two 18 px links with a 4 px gap and 4 px from the edge reach 44 px in; the dot
	// (r 3.5) stays left of them whether the strip is 300 or 310 px wide.
	const DOT_X = PLOT.right - 40;

	let cellsOf: unknown = null;
	let cells: ReturnType<typeof cellsFrom> = [];
	$: if ($fly.positions !== cellsOf) {
		cellsOf = $fly.positions;
		cells = cellsFrom($fly.positions, $fly.edges);
	}
	$: strip = routeStrip($fly, cells);
	$: labels = endLabels($fly.trail, cells, strip.nowKm, !($fly.speedKmh > 0));
	$: lag = lagSeconds($fly.trail, nowMs);
	$: lagText = lagLabel(lag);
	$: gap = gapKm(lag, $fly.speedKmh);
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
	$: newest = strip.own.length ? strip.own[strip.own.length - 1] : null;
</script>

{#if $followDevice}
	<div
		bind:this={stripEl}
		class="strip"
		class:transparent={isTransparent}
		class:mobile={$isMobile}
		role="button"
		tabindex="0"
		on:click={toggleTransparency}
		on:dblclick|stopPropagation={(e) => {
			if (!fromLink(e)) hideComponent();
		}}
		on:keydown={(e) => {
			if (e.key === 'Enter' || e.key === ' ') toggleTransparency(e);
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
				{#each strip.band as run, i (i)}
					<path class="band wide" d={bandArea(run, 'p95', 'p05')} />
					<path class="band" d={bandArea(run, 'p75', 'p25')} />
					<path class="median" d={median(run)} />
				{/each}
				{#if gap > 0}
					<rect
						class="gap"
						x={x(strip.nowKm)}
						y={PLOT.top}
						width={x(strip.nowKm + Math.min(gap, AHEAD_KM)) - x(strip.nowKm)}
						height={PLOT.bottom - PLOT.top}
					/>
				{/if}
				{#if strip.own.length > 1}
					<path class="own" d={line(strip.own)} />
				{/if}
				<line class="now" x1={x(strip.nowKm)} x2={x(strip.nowKm)} y1={PLOT.top} y2={PLOT.bottom} />
				{#if newest}
					<circle class="present" cx={x(strip.nowKm)} cy={y(newest.kmh)} r="3.5" />
				{/if}

				<text x={PLOT.left} y="24"
					><tspan class="speed">{Math.round($fly.speedKmh)}</tspan><tspan class="unit" dx="3"
						>km/h</tspan
					>{#if lagText}<tspan class="lag" dx="8">{lagText}</tspan>{/if}</text
				>
				{#if quality}
					<circle class="quality" class:fallback cx={DOT_X} cy="12" r="3.5">
						<title>{quality}</title>
					</circle>
				{/if}
				{#if labels.left}
					<text class="axis" x={PLOT.left} y="96">{labels.left}</text>
				{/if}
				<text class="axis" x={PLOT.right} y="96" text-anchor="end">{labels.right}</text>
			</svg>
		{/if}
		{#each tools as tool, i (tool.href)}
			<a
				class="open material-icons"
				style:right="{4 + (tools.length - 1 - i) * 22}px"
				href={deviceHref(
					tool.href,
					$followDevice,
					// Live delta has no drive to show: it is live only.
					tool.href === '/statistics/route-analysis' ? $pointRouteStats : null
				)}
				title={tool.name}
				aria-label={tool.name}>{tool.icon}</a
			>
		{/each}
	</div>
{/if}

<style>
	.strip {
		position: absolute;
		top: 30px;
		right: 60px;
		background: var(--km-surface-sunk);
		border-radius: 8px;
		box-shadow: 0 2px 10px var(--km-shadow-50);
		padding: 5px;
		min-width: 300px;
		max-width: 300px;
		z-index: 100;
	}

	.mobile {
		top: 80px;
	}

	.transparent {
		background: color-mix(in srgb, var(--km-surface-sunk) 50%, transparent);
		box-shadow: none;
	}

	svg {
		display: block;
		width: 100%;
		height: auto;
	}

	.muted {
		margin: 0;
		padding: 6px 48px 6px 4px;
		font-size: 12px;
		color: var(--km-text-faint);
	}

	.open {
		position: absolute;
		top: 4px;
		font-size: 18px;
		color: var(--km-text-faint-3);
		text-decoration: none;
	}

	.open:hover {
		color: var(--km-text-strong);
	}

	.axis {
		font-size: 9px;
		fill: var(--km-text-muted);
	}

	.band {
		fill: var(--km-grey-25);
	}

	.band.wide {
		fill: var(--km-grey-15);
	}

	.median {
		fill: none;
		stroke: var(--km-text-faint-2);
		stroke-width: 1;
	}

	.own {
		fill: none;
		stroke: var(--km-primary);
		stroke-width: 2;
		stroke-linejoin: round;
	}

	.now {
		stroke: var(--km-danger);
		stroke-width: 1;
	}

	.present {
		fill: var(--km-danger);
	}

	.gap {
		fill: color-mix(in srgb, var(--km-amber) 25%, transparent);
	}

	.speed {
		font-size: 21px;
		font-weight: 600;
		fill: var(--km-text-strong);
	}

	.unit {
		font-size: 10px;
		fill: var(--km-text-muted);
	}

	.lag {
		font-size: 10px;
		font-weight: 600;
		fill: var(--km-amber);
	}

	.quality {
		fill: var(--km-text-faint-2);
	}

	.quality.fallback {
		fill: var(--km-amber);
	}
</style>
