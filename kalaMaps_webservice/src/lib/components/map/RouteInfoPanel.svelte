<script lang="ts">
	import { routeLayerData, routeInfo, routeActivatedAt, routeEndpoints, followDevice, LiveData } from '$lib/stores/shared';
	import { routingMode, routeProfile, routeAlternatives } from '$lib/stores/ui';
	import { nearestCoordEta, fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { rerouteWithCurrentSettings } from '$lib/utils/osrm_router.js';

	const PROFILES: { id: 'car' | 'bike' | 'foot'; label: string; icon: string }[] = [
		{ id: 'car',  label: 'Car',  icon: 'directions_car'  },
		{ id: 'bike', label: 'Bike', icon: 'pedal_bike'      },
		{ id: 'foot', label: 'Walk', icon: 'directions_walk' },
	];

	const ROUTE_COLORS = [
		'rgb(255,50,50)',
		'rgb(100,50,255)',
		'rgb(50,255,50)',
		'rgb(255,255,100)'
	];

	// ── Profile & alternatives controls ──────────────────────────────────────
	function selectProfile(p: 'car' | 'bike' | 'foot') {
		if (p === $routeProfile) return;
		routeProfile.set(p);
		rerouteWithCurrentSettings();
	}

	function toggleAlternatives() {
		routeAlternatives.update(v => !v);
		rerouteWithCurrentSettings();
	}

	// ── ETA display ───────────────────────────────────────────────────────────
	function etaDisplay(info: typeof $routeInfo[0]): string {
		if (info.eta_s == null)      return '—';
		if (info.eta_s === undefined) return 'unavailable';
		return fmtDuration(info.eta_s);
	}

	function confClass(c: number | null): string {
		if (c == null)  return '';
		if (c >= 0.8)   return 'high';
		if (c >= 0.5)   return 'med';
		return 'low';
	}

	function confLabel(c: number | null): string {
		if (c == null)  return '';
		if (c >= 0.8)   return 'High';
		if (c >= 0.5)   return 'Med';
		return 'Low';
	}

	// ── Clear route ───────────────────────────────────────────────────────────
	function clearRoutes() {
		routeLayerData.set([]);
		routeInfo.set([]);
		routeActivatedAt.set(null);
		routeEndpoints.set(null);
		routingMode.set(false);
	}

	$: visible = $routeLayerData.length > 0;
	$: hasEps  = $routeEndpoints !== null;
</script>

{#if visible}
<div class="route-panel" role="complementary" aria-label="Route info">

	<!-- Header -->
	<div class="panel-header">
		<span class="header-label">Route</span>
		<button class="close-btn" on:click={clearRoutes} aria-label="Clear route">
			<span class="material-icons">close</span>
		</button>
	</div>

	<!-- Transport profile selector -->
	<div class="profile-row">
		{#each PROFILES as p}
			<button
				class="profile-btn"
				class:active={$routeProfile === p.id}
				on:click={() => selectProfile(p.id)}
				disabled={!hasEps}
				title={p.label}
			>
				<span class="material-icons">{p.icon}</span>
				<span class="profile-label">{p.label}</span>
			</button>
		{/each}
	</div>

	<!-- Alternatives toggle -->
	<div class="alts-row">
		<span class="row-label">Alternatives</span>
		<button
			class="toggle-btn"
			class:on={$routeAlternatives}
			on:click={toggleAlternatives}
			disabled={!hasEps}
			aria-pressed={$routeAlternatives}
			aria-label="Show alternative routes"
		>
			<span class="toggle-thumb"></span>
		</button>
	</div>

	<div class="divider"></div>

	<!-- Per-route rows -->
	{#each $routeLayerData as _layer, i}
		{@const info = $routeInfo[i]}
		<div class="route-row">
			<span class="color-dot" style="background:{ROUTE_COLORS[i] ?? '#888'}"></span>
			<div class="route-times">
				<span class="osrm-time">{fmtDuration(info?.duration ?? null)}</span>
				<span class="distance">{fmtDistance(info?.distance ?? null)}</span>
			</div>

			{#if i === 0}
				<div class="eta-col">
					{#if info?.eta_s === null}
						<span class="eta-fetching">fetching…</span>
					{:else if info?.eta_s != null}
						<span class="eta-label">hist.</span>
						<span class="eta-value">{etaDisplay(info)}</span>
						{#if info.confidence != null}
							<span class="conf-badge {confClass(info.confidence)}">{confLabel(info.confidence)}</span>
						{/if}
					{/if}
				</div>
			{/if}
		</div>
	{/each}

</div>
{/if}

<style>
	.route-panel {
		position: absolute;
		top: 30px;
		right: 370px;  /* left of FuturePositionStats which sits at right: 60px + 300px width */
		background: rgba(20, 20, 20, 0.88);
		backdrop-filter: blur(6px);
		border: 1px solid rgba(255, 255, 255, 0.1);
		border-radius: 10px;
		padding: 10px 12px 12px;
		min-width: 200px;
		max-width: 240px;
		box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
		font-size: 13px;
		color: #eee;
		z-index: 100;
		user-select: none;
	}

	/* On mobile: anchor to top-right and avoid FuturePositionStats */
	@media (max-width: 1023px) {
		.route-panel {
			right: 10px;
			top: 160px;
		}
	}

	/* ── Header ─────────────────────────────────────────────────────────────── */
	.panel-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 10px;
	}

	.header-label {
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.07em;
		color: #999;
	}

	.close-btn {
		background: none;
		border: none;
		cursor: pointer;
		color: #666;
		padding: 0;
		display: flex;
		align-items: center;
		line-height: 1;
		transition: color 0.15s;
	}
	.close-btn:hover { color: #ccc; }
	.close-btn .material-icons { font-size: 16px; }

	/* ── Profile selector ───────────────────────────────────────────────────── */
	.profile-row {
		display: flex;
		gap: 6px;
		margin-bottom: 10px;
	}

	.profile-btn {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 6px 4px;
		background: rgba(255, 255, 255, 0.07);
		border: 1px solid rgba(255, 255, 255, 0.1);
		border-radius: 6px;
		color: #999;
		cursor: pointer;
		font-family: inherit;
		font-size: 10px;
		font-weight: 500;
		transition: background 0.15s, color 0.15s, border-color 0.15s;
	}
	.profile-btn .material-icons { font-size: 18px; }
	.profile-label { font-size: 10px; }

	.profile-btn:hover:not(:disabled) {
		background: rgba(255, 255, 255, 0.12);
		color: #ddd;
	}

	.profile-btn.active {
		background: rgba(26, 115, 232, 0.25);
		border-color: rgba(26, 115, 232, 0.6);
		color: #6faff5;
	}

	.profile-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	/* ── Alternatives toggle ────────────────────────────────────────────────── */
	.alts-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 0;
	}

	.row-label {
		font-size: 12px;
		color: #999;
	}

	.toggle-btn {
		position: relative;
		width: 36px;
		height: 20px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.15);
		border: none;
		cursor: pointer;
		padding: 0;
		transition: background 0.2s;
		flex-shrink: 0;
	}
	.toggle-btn.on { background: rgba(26, 115, 232, 0.7); }
	.toggle-btn:disabled { opacity: 0.35; cursor: default; }

	.toggle-thumb {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #fff;
		box-shadow: 0 1px 3px rgba(0,0,0,0.4);
		transition: transform 0.2s;
	}
	.toggle-btn.on .toggle-thumb { transform: translateX(16px); }

	/* ── Divider ────────────────────────────────────────────────────────────── */
	.divider {
		height: 1px;
		background: rgba(255, 255, 255, 0.1);
		margin: 10px 0;
	}

	/* ── Route rows ─────────────────────────────────────────────────────────── */
	.route-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 6px;
		min-height: 28px;
	}

	.color-dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.route-times {
		display: flex;
		flex-direction: column;
		gap: 1px;
		flex: 1;
	}

	.osrm-time {
		font-weight: 600;
		font-size: 14px;
		color: #eee;
	}

	.distance {
		font-size: 11px;
		color: #777;
	}

	/* ── ETA column ─────────────────────────────────────────────────────────── */
	.eta-col {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
		min-width: 60px;
	}

	.eta-fetching {
		font-size: 11px;
		color: #555;
		font-style: italic;
	}

	.eta-label {
		font-size: 10px;
		color: #666;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.eta-value {
		font-size: 13px;
		font-weight: 600;
		color: #ccc;
	}

	.conf-badge {
		font-size: 10px;
		font-weight: 600;
		padding: 1px 4px;
		border-radius: 3px;
	}
	.conf-badge.high { background: rgba(30, 142, 62, 0.3);  color: #5cd87a; }
	.conf-badge.med  { background: rgba(180, 100, 0, 0.3);  color: #e8a838; }
	.conf-badge.low  { background: rgba(197, 34, 31, 0.3);  color: #f47474; }
</style>
