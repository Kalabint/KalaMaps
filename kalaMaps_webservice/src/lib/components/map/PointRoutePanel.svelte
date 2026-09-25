<script lang="ts">
	import {
		pointRouteStats,
		pointRouteLoading,
		pointRouteError,
		clearPointRoute
	} from '$lib/stores/pointRoute';
	import { deviceRefKey } from '$lib/deviceRef';
	import { qualityWarnings } from '$lib/utils/tripQuality';

	/** The surface's device list. Matched on serverId AND id: ids repeat across servers. */
	export let devices: { serverId: string; id?: number; deviceId?: number; name?: string }[] = [];
	/** In a panel's flow instead of floating over the map: no corner, no drag. */
	export let inline = false;
	/** Header and one line of totals only; implies inline. */
	export let compact = false;
	/** The header's expand button toggles between the full grid and one line. */
	export let expandable = false;
	/** Expandable only: start with the full grid. */
	export let expanded = false;
	let detail = expanded;
	$: short = compact || (expandable && !detail);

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

	/** dd.mm.yyyy HH:MM, local time, 24 h. */
	function clock(ms: number): string {
		const d = new Date(ms);
		const p = (n: number) => String(n).padStart(2, '0');
		return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
	}

	$: stats = $pointRouteStats;
	$: deviceName = stats
		? (devices.find((d) => d.serverId === stats.serverId && (d.id ?? d.deviceId) === stats.deviceId)
				?.name ?? `Device ${stats.deviceId}`)
		: '';
	$: stoppedS = stats ? Math.max(0, stats.durationS - stats.movingS) : 0;
	$: warnings = qualityWarnings(stats?.quality);

	// This panel already resolved which trip it is: device, server and the exact
	// [from, to] that /extent returned. Those are the three things trip-replay
	// needs to load one, so the link carries them rather than dropping the user on
	// the device-and-date pickers to find the same trip again by hand.
	$: replayHref = stats
		? '/trip-replay?' +
			new URLSearchParams({
				device: deviceRefKey({ serverId: stats.serverId, deviceId: stats.deviceId }),
				from: new Date(stats.from).toISOString(),
				to: new Date(stats.to).toISOString()
			})
		: '';

	// Drag-to-move. null = docked bottom-right (the CSS default); once dragged the
	// panel is positioned absolutely and KEEPS that spot across trips, so moving it
	// off something you wanted to see is a one-time action, not per click.
	let panel: HTMLDivElement | null = null;
	let pos: { x: number; y: number } | null = null;
	let grab: { dx: number; dy: number } | null = null;

	/** Keep the panel reachable: its header must stay on screen even if the window
	 *  is resized smaller than the position it was dropped at. */
	function clamp(x: number, y: number): { x: number; y: number } {
		const w = panel?.offsetWidth ?? 280;
		const h = panel?.offsetHeight ?? 120;
		return {
			x: Math.max(0, Math.min(x, window.innerWidth - w)),
			y: Math.max(0, Math.min(y, window.innerHeight - h))
		};
	}

	function onGrab(e: PointerEvent): void {
		// Let the controls in the header be controls: a drag started on the replay
		// link or the close button would swallow the click.
		if (inline || compact || (e.target as HTMLElement).closest('button, a')) return;
		if (!panel) return;
		const r = panel.getBoundingClientRect();
		grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
		// Pointer capture, so a fast drag that outruns the cursor keeps tracking and
		// never leaks the move to the map underneath.
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		e.preventDefault();
	}

	function onMove(e: PointerEvent): void {
		if (!grab) return;
		pos = clamp(e.clientX - grab.dx, e.clientY - grab.dy);
	}

	function onDrop(e: PointerEvent): void {
		if (!grab) return;
		grab = null;
		(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
	}

	function onResize(): void {
		if (pos) pos = clamp(pos.x, pos.y);
	}
</script>

<svelte:window on:resize={onResize} />

{#if $pointRouteLoading || $pointRouteError || stats}
	<div
		class="pr-panel"
		class:pr-floating={pos !== null}
		class:pr-inline={inline || compact}
		class:pr-compact={short}
		bind:this={panel}
		style={pos ? `left:${pos.x}px; top:${pos.y}px;` : ''}
	>
		<!-- svelte-ignore a11y-no-static-element-interactions -->
		<div
			class="pr-head"
			class:pr-dragging={grab !== null}
			on:pointerdown={onGrab}
			on:pointermove={onMove}
			on:pointerup={onDrop}
			on:pointercancel={onDrop}
		>
			<span class="material-icons">route</span>
			<span class="pr-title">{$pointRouteLoading ? 'Resolving trip…' : deviceName}</span>
			{#if stats}
				<a
					class="pr-act"
					href={replayHref}
					title="Replay this trip"
					aria-label="Open this trip in replay"
				>
					<span class="material-icons">play_circle</span>
				</a>
			{/if}
			{#if expandable && stats}
				<button
					class="pr-act"
					title={detail ? 'Fewer details' : 'All details'}
					aria-label={detail ? 'Fewer details' : 'All details'}
					on:click={() => (detail = !detail)}
				>
					<span class="material-icons">{detail ? 'expand_less' : 'expand_more'}</span>
				</button>
			{/if}
			<button class="pr-close" aria-label="Clear route" on:click={clearPointRoute}>
				<span class="material-icons">close</span>
			</button>
		</div>

		{#if $pointRouteError}
			<p class="pr-error">{$pointRouteError}</p>
		{:else if stats}
			{#if short}
				<div class="pr-line">
					{clock(stats.from)} · {stats.distanceKm.toFixed(1)} km · {hms(stats.durationS)} · max
					{stats.maxKmh.toFixed(0)} km/h
				</div>
			{:else}
				<div class="pr-when">{clock(stats.from)} → {clock(stats.to)}</div>
				<div class="pr-grid">
					<div><span>Distance</span><strong>{stats.distanceKm.toFixed(1)} km</strong></div>
					<div><span>Travel time</span><strong>{hms(stats.durationS)}</strong></div>
					<div><span>Moving</span><strong>{hms(stats.movingS)}</strong></div>
					<div><span>Stopped</span><strong>{hms(stoppedS)}</strong></div>
					<div><span>Avg</span><strong>{stats.avgKmh.toFixed(0)} km/h</strong></div>
					<div><span>Avg moving</span><strong>{stats.avgMovingKmh.toFixed(0)} km/h</strong></div>
					<div><span>Max</span><strong>{stats.maxKmh.toFixed(0)} km/h</strong></div>
					<!-- The TRIP's fix count, server-measured at full detail — NOT the drawn
				     count, which is a property of the current zoom once the track is LOD'd. -->
					<div><span>Points</span><strong>{stats.points}</strong></div>
				</div>
			{/if}
			{#if expandable && !detail && warnings.length}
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
	.pr-compact {
		margin-bottom: 6px;
		padding: 6px 10px;
	}
	.pr-warn {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		margin-top: 6px;
		font-size: 12px;
		color: #f0b429;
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
		color: #ddd;
	}
	/* Top-right under the zoom/compass controls: bottom-right belongs to the
	   gauges (VehicleGauges, z 500), which drew over this card. */
	.pr-panel {
		position: absolute;
		right: 12px;
		top: 110px;
		z-index: 5;
		width: 280px;
		padding: 10px 12px 12px;
		border-radius: 8px;
		background: rgba(30, 30, 30, 0.92);
		color: #eee;
		font-size: 13px;
		box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
	}

	/* Dropped position wins over the docked corner; right must be released or
	   the panel would be pinned by both side edges and stretch. */
	.pr-panel.pr-floating {
		right: auto;
	}
	@media (max-width: 1023px) {
		.pr-panel:not(.pr-floating) {
			top: 166px;
		}
	}
	.pr-panel.pr-inline {
		position: static;
		width: auto;
		margin-bottom: 14px;
		box-shadow: none;
	}

	.pr-head {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 6px;
		cursor: grab;
		/* The map is a touch-drag surface; without this a drag on the header pans
		   the map underneath on touch devices instead of moving the panel. */
		touch-action: none;
		user-select: none;
	}

	.pr-head.pr-dragging {
		cursor: grabbing;
	}

	.pr-head .material-icons {
		font-size: 18px;
		color: #4fc3f7;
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
		color: #aaa;
		cursor: pointer;
		padding: 0;
		display: flex;
	}
	.pr-act {
		text-decoration: none;
		margin-right: 6px;
	}
	.pr-act:hover {
		color: #4a90e2;
	}

	.pr-close:hover {
		color: #fff;
	}

	.pr-close .material-icons {
		font-size: 18px;
		color: inherit;
	}

	.pr-when {
		color: #aaa;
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
		color: #999;
		font-size: 11px;
	}

	.pr-grid strong {
		font-weight: 600;
	}

	.pr-error {
		margin: 0;
		color: #ef9a9a;
	}
</style>
