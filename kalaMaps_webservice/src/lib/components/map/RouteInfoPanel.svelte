<script lang="ts">
	import { routeLayerData, routeInfo, routeActivatedAt, followDevice, LiveData } from '$lib/stores/shared';
	import { routingMode } from '$lib/stores/ui';
	import { nearestCoordEta, fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';

	// Route colours matching osrm_router.js
	const ROUTE_COLORS = [
		'rgb(255,50,50)',
		'rgb(100,50,255)',
		'rgb(50,255,50)',
		'rgb(255,255,100)'
	];

	// ── Live countdown state ───────────────────────────────────────────────────
	let liveEta: string    = '';
	let liveRemain: string = '';
	let speedHint: string  = '';

	$: if ($followDevice && $routeInfo.length > 0 && $routeInfo[0].coords) {
		const pos  = $LiveData.positions[$followDevice];
		const info = $routeInfo[0];

		if (pos?.position && info.eta_profile) {
			const [lon, lat] = pos.position;
			const speedKmh   = (pos.speed ?? 0) * 1.852;   // Traccar sends knots
			const remainSec  = nearestCoordEta(info.coords, info.eta_profile, [lon, lat]);

			if (remainSec == null) {
				liveEta = liveRemain = speedHint = '';
			} else if (speedKmh < 2) {
				liveEta    = 'stopped';
				liveRemain = fmtDuration(remainSec);
				speedHint  = '';
			} else {
				// Lerp current speed into near-term ETA over a 5-minute horizon.
				// Beyond the horizon the historical profile takes over unchanged.
				const HORIZON_S  = 300;
				const near       = Math.min(remainSec, HORIZON_S);
				const far        = remainSec - near;
				const ratio      = (info.p50_speed_kmh ?? speedKmh) / speedKmh;
				const adjustedSec = near * ratio + far;
				liveEta    = fmtDuration(adjustedSec);
				liveRemain = '';
				speedHint  = speedKmh > (info.p50_speed_kmh ?? 0) * 1.2 ? '↑ fast' :
				             speedKmh < (info.p50_speed_kmh ?? 0) * 0.8 ? '↓ slow' : '';
			}
		}
	}

	// ── Format ETA range ──────────────────────────────────────────────────────
	function etaRange(info: typeof $routeInfo[0]): string {
		if (info.eta_s == null) return '—';
		const max = info.eta_max_s ?? info.eta_s;
		const spread = max - (info.eta_min_s ?? info.eta_s);
		if (spread / info.eta_s < 0.2) return fmtDuration(info.eta_s);
		return `${fmtDuration(info.eta_s)}, up to ${fmtDuration(max)}`;
	}

	// ── Confidence badge ──────────────────────────────────────────────────────
	function confBadge(c: number | null): string {
		if (c == null) return '';
		if (c >= 0.8)  return '●';   // high coverage — solid dot
		if (c >= 0.5)  return '◑';   // medium
		return '○';                   // low — empty dot
	}

	// ── Clear route ───────────────────────────────────────────────────────────
	function clearRoutes() {
		routeLayerData.set([]);
		routeInfo.set([]);
		routeActivatedAt.set(null);
		routingMode.set(false);
	}

	$: visible = $routeLayerData.length > 0;
</script>

{#if visible}
<div class="route-panel" role="complementary" aria-label="Route info">
	<!-- Header row -->
	<div class="panel-header">
		<span class="label">Route</span>
		<button class="close-btn" on:click={clearRoutes} aria-label="Clear route">✕</button>
	</div>

	<!-- Per-route rows -->
	{#each $routeLayerData as _layer, i}
		{@const info = $routeInfo[i]}
		<div class="route-row">
			<span class="color-dot" style="background:{ROUTE_COLORS[i] ?? '#888'}"></span>
			<span class="osrm-time">{fmtDuration(info?.duration ?? null)}</span>
			<span class="distance">{fmtDistance(info?.distance ?? null)}</span>

			{#if i === 0 && info?.eta_s != null}
				<div class="eta-block">
					<span class="eta-label">Historical:</span>
					<span class="eta-value">{etaRange(info)}</span>
					<span class="conf-badge" title="Data coverage">{confBadge(info.confidence)}</span>
				</div>
			{:else if i === 0 && info != null && info.eta_s === null}
				<div class="eta-block loading">fetching…</div>
			{/if}
		</div>
	{/each}

	<!-- Live countdown (only when following a device on the primary route) -->
	{#if $followDevice && $routeInfo[0]?.coords && liveEta}
		<div class="live-row">
			<span class="live-label">Live ETA</span>
			<span class="live-eta">{liveEta}</span>
			{#if liveRemain}<span class="live-remain">({liveRemain} left)</span>{/if}
			{#if speedHint}<span class="speed-hint">{speedHint}</span>{/if}
		</div>
	{/if}
</div>
{/if}

<style>
	.route-panel {
		position: absolute;
		top: 155px;
		right: 60px;
		background: rgba(255, 255, 255, 0.93);
		backdrop-filter: blur(4px);
		border-radius: 8px;
		padding: 8px 12px;
		min-width: 200px;
		max-width: 260px;
		box-shadow: 0 2px 8px rgba(0,0,0,0.18);
		font-size: 13px;
		z-index: 100;
		user-select: none;
	}

	.panel-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 6px;
	}

	.label {
		font-weight: 600;
		font-size: 12px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: #555;
	}

	.close-btn {
		background: none;
		border: none;
		cursor: pointer;
		font-size: 14px;
		color: #888;
		padding: 0 2px;
		line-height: 1;
	}
	.close-btn:hover { color: #333; }

	.route-row {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		margin-bottom: 4px;
	}

	.color-dot {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.osrm-time { font-weight: 600; }
	.distance  { color: #666; font-size: 12px; }

	.eta-block {
		width: 100%;
		padding-left: 16px;
		font-size: 12px;
		color: #444;
		display: flex;
		gap: 4px;
		align-items: center;
	}
	.eta-block.loading { color: #aaa; font-style: italic; }
	.eta-label  { color: #888; }
	.eta-value  { font-weight: 500; }
	.conf-badge { font-size: 10px; color: #888; margin-left: 2px; }

	.live-row {
		margin-top: 6px;
		padding-top: 6px;
		border-top: 1px solid #e8e8e8;
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}

	.live-label  { font-size: 11px; color: #888; }
	.live-eta    { font-weight: 700; font-size: 15px; color: #222; }
	.live-remain { font-size: 11px; color: #666; }
	.speed-hint  { font-size: 11px; color: #e67e22; margin-left: auto; }
</style>
