<script lang="ts">
	import { minuteStamp } from '$lib/utils/dateLabels';
	import { browser } from '$app/environment';
	import { fade } from 'svelte/transition';
	import { FADE } from '$lib/utils/fade';
	import {
		type PointRouteStats,
		pointRouteStats,
		pointRouteLoading,
		pointRouteError,
		pointRoutePath,
		pointRouteLateQuality,
		clearPointRoute
	} from '$lib/stores/pointRoute';
	import { qualityWarnings } from '$lib/utils/tripQuality';
	import TripLinks from '$lib/components/TripLinks.svelte';
	import { topSpeed } from '$lib/utils/driveSummary';
	import PlaceEnds from '$lib/components/PlaceEnds.svelte';

	/** The surface's device list. Matched on serverId AND id: ids repeat across servers. */
	export let devices: { serverId: string; id?: number; deviceId?: number; name?: string }[] = [];
	/** On a phone the card starts as its header line alone, which then says which drive. */
	export let foldable = false;

	/** Full grid on a desktop, one line on a phone; the header's button toggles. */
	const wide = browser && window.matchMedia('(min-width: 1024px)').matches;
	let detail = wide;
	$: short = !detail;
	// A foldable card's button folds and opens it; its full grid is behind "Details".
	const folds = foldable && !wide;
	let folded = folds;
	$: toggleLabel = folds ? (folded ? 'Open' : 'Fold') : detail ? 'Fewer details' : 'All details';

	function toggle(): void {
		if (!folds) {
			detail = !detail;
			return;
		}
		folded = !folded;
		detail = false;
	}

	/** h:mm:ss of a measured span — never a forecast. */
	function hms(seconds: number): string {
		const s = Math.max(0, Math.round(seconds));
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		const r = s % 60;
		return h > 0
			? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
			: `${m}:${String(r).padStart(2, '0')}`;
	}

	/** What the loading shell lays out: the loaded card's structure, values hidden. */
	const PLACEHOLDER: PointRouteStats = {
		deviceId: 0,
		serverId: '',
		from: 0,
		to: 0,
		durationS: 0,
		movingS: 0,
		distanceKm: 0,
		avgKmh: 0,
		avgMovingKmh: 0,
		maxKmh: 0,
		points: 0,
		quality: null,
		detail: ''
	};

	$: stats = $pointRouteStats;
	// A selection under way shows the shell, also over the previous drive's values.
	$: shell = $pointRouteLoading;
	$: view = shell ? PLACEHOLDER : stats;
	// The higher of the two averages shown is the one a maximum has to reach.
	$: top = view ? topSpeed(view.maxKmh, view.avgMovingKmh) : null;
	// The card's height once loaded: the loading and error states keep it, so the dock does not jump.
	let h = 0;
	let held = 0;
	$: if (h && stats && !shell && !$pointRouteError) held = h;
	$: deviceName = stats
		? (devices.find((d) => d.serverId === stats.serverId && (d.id ?? d.deviceId) === stats.deviceId)
				?.name ?? `Device ${stats.deviceId}`)
		: '';
	$: stoppedS = view ? Math.max(0, view.durationS - view.movingS) : 0;
	// Warnings that come after the card are counted in its header, where nothing
	// moves for them; the tap there lists them.
	$: late = qualityWarnings($pointRouteLateQuality);
	let lateOpen = false;
	$: if (stats) lateOpen = false;
	$: warnings = lateOpen ? late : qualityWarnings(stats?.quality);
	$: lateCount = shell || lateOpen ? 0 : late.length;

	function openLate(): void {
		lateOpen = true;
		folded = false;
		detail = true;
	}
	$: first = $pointRoutePath[0];
	$: last = $pointRoutePath[$pointRoutePath.length - 1];
</script>

{#if $pointRouteLoading || $pointRouteError || stats}
	<div
		transition:fade={{ duration: FADE.ms }}
		class="pr-panel"
		class:capped={folds && detail}
		bind:clientHeight={h}
		style:min-height={(shell || $pointRouteError) && held ? `${held}px` : undefined}
	>
		<div class="pr-head" class:folded>
			<span class="material-icons">route</span>
			{#if shell}
				<span class="pr-title sk">Device name</span>
			{:else if folded && stats}
				<button class="pr-title pr-open" on:click={toggle}>
					{deviceName}<span class="pr-sum"
						>&nbsp;· {minuteStamp(stats.from)} · {stats.distanceKm.toFixed(1)} km</span
					>
				</button>
			{:else}
				<span class="pr-title">{deviceName}</span>
			{/if}
			{#if stats && lateCount}
				<button
					class="pr-act pr-late"
					title={late.join('\n')}
					aria-label="{lateCount} data-quality warning{lateCount === 1 ? '' : 's'}"
					on:click={openLate}
				>
					<span class="material-icons">warning_amber</span>{lateCount}
				</button>
			{/if}
			{#if stats}
				<button
					class="pr-act"
					title={toggleLabel}
					aria-label={toggleLabel}
					aria-expanded={folds ? !folded : detail}
					on:click={toggle}
				>
					<span class="material-icons"
						>{(folds ? !folded : detail) ? 'expand_less' : 'expand_more'}</span
					>
				</button>
			{/if}
			<button class="pr-close" aria-label="Clear route" on:click={clearPointRoute}>
				<span class="material-icons">close</span>
			</button>
		</div>

		{#if $pointRouteError}
			<p class="pr-error">{$pointRouteError}</p>
		{:else if view && !folded}
			<TripLinks trip={shell ? undefined : view} />
			{#if !shell && first && last}
				<PlaceEnds
					ends={{ startLat: first.lat, startLon: first.lng, endLat: last.lat, endLon: last.lng }}
				/>
			{/if}
			{#if short}
				<div class="pr-line" class:sk={shell}>
					{minuteStamp(view.from)} · {view.distanceKm.toFixed(1)} km · {hms(view.durationS)}
					{#if top !== null}· max {top.toFixed(0)} km/h{/if}
					{#if folds && !shell}
						· <button class="pr-more" on:click={() => (detail = true)}>Details</button>
					{/if}
				</div>
			{:else}
				<div class="pr-when" class:sk={shell}>
					{minuteStamp(view.from)} → {minuteStamp(view.to)}
				</div>
				<div class="pr-grid">
					<div>
						<span>Distance</span><strong class:sk={shell}>{view.distanceKm.toFixed(1)} km</strong>
					</div>
					<div><span>Travel time</span><strong class:sk={shell}>{hms(view.durationS)}</strong></div>
					<div><span>Moving</span><strong class:sk={shell}>{hms(view.movingS)}</strong></div>
					<div><span>Stopped</span><strong class:sk={shell}>{hms(stoppedS)}</strong></div>
					<div><span>Avg</span><strong class:sk={shell}>{view.avgKmh.toFixed(0)} km/h</strong></div>
					<div>
						<span>Avg moving</span><strong class:sk={shell}
							>{view.avgMovingKmh.toFixed(0)} km/h</strong
						>
					</div>
					{#if top !== null}
						<div><span>Max</span><strong class:sk={shell}>{top.toFixed(0)} km/h</strong></div>
					{/if}
					<!-- The TRIP's fix count, server-measured at full detail — NOT the drawn
				     count, which is a property of the current zoom once the track is LOD'd. -->
					<div><span>Points</span><strong class:sk={shell}>{view.points}</strong></div>
				</div>
			{/if}
			{#if shell}
				<!-- no warnings in the shell -->
			{:else if !detail && warnings.length}
				<button
					class="pr-warn pr-warn-sum"
					title={warnings.join('\n')}
					on:click={() => (detail = true)}
				>
					<span class="material-icons">warning_amber</span>{warnings.length} data-quality warning{warnings.length ===
					1
						? ''
						: 's'}
				</button>
			{:else}
				{#each warnings as w (w)}
					<div class="pr-warn"><span class="material-icons">warning_amber</span>{w}</div>
				{/each}
			{/if}
		{/if}
	</div>
{/if}

<style>
	.pr-warn {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin-top: 6px;
		font-size: 12px;
		color: var(--km-warn-text);
	}
	.pr-warn-sum {
		padding: 0;
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
	}
	.pr-warn .material-icons {
		font-size: 16px;
	}
	.pr-line {
		font-size: 12px;
		color: var(--km-text-2);
	}
	/* The surface is the dock's (BottomDock). */
	.pr-panel {
		--trip-links-bleed: 12px; /* = the padding below */
		padding: 10px 12px 12px;
		font-size: 13px;
	}

	/* The full grid beside a chart: it scrolls in the card, so that chart and map stay. */
	.pr-panel.capped {
		max-height: 24dvh;
		overflow-y: auto;
	}
	.pr-head {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 6px;
	}
	.pr-head.folded {
		margin-bottom: 0;
	}
	.pr-panel:has(.folded) {
		padding-bottom: 10px;
	}
	.pr-open {
		min-width: 0;
		padding: 0;
		background: none;
		border: none;
		color: inherit;
		font: inherit;
		font-weight: 600;
		text-align: left;
		cursor: pointer;
	}
	.pr-sum {
		font-weight: 400;
		color: var(--km-text-2);
	}
	.pr-more {
		padding: 0;
		background: none;
		border: none;
		color: var(--km-accent);
		font: inherit;
		cursor: pointer;
	}

	.pr-head .material-icons {
		font-size: 18px;
		color: var(--km-accent);
	}

	.pr-title.sk {
		flex: 0 1 8em;
		margin-right: auto;
	}
	.pr-title {
		flex: 1;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pr-close,
	.pr-act {
		background: none;
		border: none;
		color: var(--km-text-5);
		cursor: pointer;
		padding: 0;
		display: flex;
	}
	.pr-act {
		text-decoration: none;
		margin-right: 6px;
	}
	.pr-act:hover {
		color: var(--km-accent);
	}
	.pr-late,
	.pr-late:hover {
		align-items: center;
		gap: 2px;
		color: var(--km-warn-text);
		font-size: 12px;
	}
	.pr-head .pr-late .material-icons {
		color: inherit;
	}

	.pr-close:hover {
		color: var(--km-text-strong);
	}

	.pr-close .material-icons {
		font-size: 18px;
		color: inherit;
	}

	.pr-when {
		color: var(--km-text-5);
		font-size: 12px;
		margin-bottom: 8px;
	}

	.pr-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 6px 10px;
	}

	.pr-grid div {
		display: flex;
		flex-direction: column;
	}

	.pr-grid span {
		color: var(--km-text-muted);
		font-size: 11px;
	}

	.pr-grid strong {
		font-weight: 600;
	}

	.pr-error {
		margin: 0;
		color: var(--km-danger-pale);
	}
</style>
