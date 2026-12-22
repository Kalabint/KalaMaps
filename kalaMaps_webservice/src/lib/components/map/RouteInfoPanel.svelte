<script lang="ts">
	import {
		routeLayerData,
		routeInfo,
		routeActivatedAt,
		routeEndpoints,
		routePoints
	} from '$lib/stores/shared';
	import { routingMode, routeProfile, routeAlternatives, editingEndpoint } from '$lib/stores/ui';
	import { fmtDuration, fmtDistance, fmtBounds } from '$lib/utils/route_eta.js';
	import { rerouteWithCurrentSettings, reverseRoute } from '$lib/utils/osrm_router.js';

	const PROFILES: { id: 'car' | 'bike' | 'foot'; label: string; icon: string }[] = [
		{ id: 'car', label: 'Car', icon: 'directions_car' },
		{ id: 'bike', label: 'Bike', icon: 'pedal_bike' },
		{ id: 'foot', label: 'Walk', icon: 'directions_walk' }
	];

	/** In a container's flow (the statistics panel): no drag, no minimise, no floating chrome. */
	export let inline = false;

	// theme-lint: data colour (alternative routes on the map)
	const ROUTE_COLORS = ['rgb(255,50,50)', 'rgb(100,50,255)', 'rgb(50,255,50)', 'rgb(255,255,100)'];

	// ── Drag state ────────────────────────────────────────────────────────────
	let x = 80;
	let y = 80;
	let dragging = false;
	let dragStartX = 0;
	let dragStartY = 0;
	let panelEl: HTMLDivElement;

	/** Movement past this is a drag, so the chip's restore-click does not fire. */
	const DRAG_SLOP_PX = 4;
	let dragMoved = false;

	function onPointerDown(e: PointerEvent) {
		if (inline || (e.target as HTMLElement).closest('button')) return;
		dragging = true;
		dragMoved = false;
		dragStartX = e.clientX - x;
		dragStartY = e.clientY - y;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function onPointerMove(e: PointerEvent) {
		if (!dragging) return;
		const nx = e.clientX - dragStartX;
		const ny = e.clientY - dragStartY;
		if (Math.abs(nx - x) + Math.abs(ny - y) > 0) dragMoved ||= true;
		x = nx;
		y = ny;
	}

	function onPointerUp(_e: PointerEvent) {
		dragging = false;
	}

	/** The chip both moves and restores; a drag must not count as the restore tap. */
	function onChipPointerDown(e: PointerEvent) {
		chipDownX = e.clientX;
		chipDownY = e.clientY;
		onPointerDown(e);
	}
	let chipDownX = 0;
	let chipDownY = 0;
	function onChipClick(e: MouseEvent) {
		if (Math.abs(e.clientX - chipDownX) + Math.abs(e.clientY - chipDownY) > DRAG_SLOP_PX) return;
		panelMinimized = false;
	}

	// ── Settings collapse ─────────────────────────────────────────────────────
	let settingsOpen = true;
	let _hasAutoCollapsed = false;

	// Auto-collapse once the first ETA arrives
	$: if (!_hasAutoCollapsed && $routeInfo[0]?.eta_s != null) {
		settingsOpen = false;
		_hasAutoCollapsed = true;
	}

	// ── Profile & alternatives controls ──────────────────────────────────────
	function selectProfile(p: 'car' | 'bike' | 'foot') {
		if (p === $routeProfile) return;
		routeProfile.set(p);
		rerouteWithCurrentSettings();
	}

	function toggleAlternatives() {
		routeAlternatives.update((v) => !v);
		rerouteWithCurrentSettings();
	}

	// ── Endpoint editing ──────────────────────────────────────────────────────
	function startEditEndpoint(which: 'start' | 'end') {
		editingEndpoint.set($editingEndpoint === which ? null : which);
	}

	function fmtCoord(lonLat: [number, number]): string {
		return `${lonLat[1].toFixed(4)}, ${lonLat[0].toFixed(4)}`;
	}

	// ── ETA display ───────────────────────────────────────────────────────────
	function confClass(c: number | null): string {
		if (c == null) return '';
		if (c >= 0.8) return 'high';
		if (c >= 0.5) return 'med';
		return 'low';
	}

	function confLabel(c: number | null): string {
		if (c == null) return '';
		if (c >= 0.8) return 'High';
		if (c >= 0.5) return 'Med';
		return 'Low';
	}

	// ── Active profile meta ───────────────────────────────────────────────────
	$: activeProfile = PROFILES.find((p) => p.id === $routeProfile) ?? PROFILES[0];

	// ── Panel visibility (minimize vs clear) ─────────────────────────────────
	let panelMinimized = false;

	// ── Clear route ───────────────────────────────────────────────────────────
	function clearRoutes() {
		routeLayerData.set([]);
		routeInfo.set([]);
		routeActivatedAt.set(null);
		routeEndpoints.set(null);
		routePoints.set([]); // also drop a pending first-press pin
		routingMode.set(false);
		editingEndpoint.set(null);
		settingsOpen = true;
		_hasAutoCollapsed = false;
		panelMinimized = false;
	}

	$: visible = $routeLayerData.length > 0;
	$: hasEps = $routeEndpoints !== null;
	$: editingHint =
		$editingEndpoint === 'start'
			? 'Click map for new start'
			: $editingEndpoint === 'end'
				? 'Click map for new end'
				: null;
</script>

{#if visible}
	<!-- ── Minimized restore chip ──────────────────────────────────────────── -->
	{#if panelMinimized && !inline}
		<div
			class="route-chip"
			class:dragging
			style="left:{x}px; top:{y}px"
			on:pointerdown={onChipPointerDown}
			on:pointermove={onPointerMove}
			on:pointerup={onPointerUp}
			on:click={onChipClick}
			on:keydown={(e) => {
				if (e.key === 'Enter' || e.key === ' ') panelMinimized = false;
			}}
			role="button"
			tabindex="0"
			aria-label="Restore route panel"
		>
			<span class="material-icons chip-icon">{activeProfile.icon}</span>
			<span class="chip-time">{fmtDuration($routeInfo[0]?.duration ?? null)}</span>
			<button
				class="chip-clear-btn"
				on:click|stopPropagation={clearRoutes}
				aria-label="Clear route"
				title="Clear route"
			>
				<span class="material-icons">close</span>
			</button>
		</div>

		<!-- ── Full panel ──────────────────────────────────────────────────────── -->
	{:else}
		<div
			class="route-panel"
			class:dragging
			class:inline
			style={inline ? undefined : `left:${x}px; top:${y}px`}
			bind:this={panelEl}
			on:pointerdown={onPointerDown}
			on:pointermove={onPointerMove}
			on:pointerup={onPointerUp}
			role="complementary"
			aria-label="Route info"
		>
			<!-- Header / drag handle -->
			<div class="panel-header">
				{#if !inline}<span class="drag-hint material-icons">drag_indicator</span>{/if}
				<span class="header-label">Route</span>

				<!-- Compact profile + alt indicator when collapsed -->
				{#if !settingsOpen}
					<button
						class="compact-profile-btn"
						on:click={() => (settingsOpen = true)}
						title="Edit route settings"
						aria-label="Expand route settings"
					>
						<span class="material-icons">{activeProfile.icon}</span>
						{#if $routeAlternatives}
							<span class="alt-pip" title="Alternatives on"></span>
						{/if}
					</button>
				{/if}

				<button
					class="chevron-btn"
					on:click={() => (settingsOpen = !settingsOpen)}
					aria-label={settingsOpen ? 'Collapse settings' : 'Expand settings'}
					title={settingsOpen ? 'Collapse' : 'Settings'}
				>
					<span class="material-icons">{settingsOpen ? 'expand_less' : 'tune'}</span>
				</button>

				<!-- Minimize (hide panel, keep route) -->
				<button
					hidden={inline}
					class="minimize-btn"
					on:click={() => (panelMinimized = true)}
					aria-label="Minimize panel"
					title="Minimize"
				>
					<span class="material-icons">minimize</span>
				</button>

				<!-- Reverse route -->
				<button
					class="close-btn"
					on:click={reverseRoute}
					aria-label="Reverse route"
					title="Reverse route"
				>
					<span class="material-icons">swap_vert</span>
				</button>
				<!-- Clear route -->
				<button
					class="close-btn"
					on:click={clearRoutes}
					aria-label="Clear route"
					title="Clear route"
				>
					<span class="material-icons">delete_outline</span>
				</button>
			</div>

			<!-- Collapsible settings ─────────────────────────────────────────────── -->
			{#if settingsOpen}
				<!-- Transport profile selector -->
				<div class="profile-row">
					{#each PROFILES as p (p.id)}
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
			{/if}

			<div class="divider"></div>

			<!-- Per-route rows -->
			{#each $routeLayerData as _layer, i (i)}
				{@const info = $routeInfo[i]}
				<div class="route-row">
					<span class="color-dot" style="background:{ROUTE_COLORS[i] ?? 'var(--km-text-faint)'}"
					></span>
					<div class="route-times">
						<span class="osrm-time">{fmtDuration(info?.duration ?? null)}</span>
						<span class="distance">{fmtDistance(info?.distance ?? null)}</span>
					</div>

					{#if i === 0}
						<div class="eta-col">
							{#if info?.eta_s === null}
								<span class="eta-fetching">fetching…</span>
							{:else if info?.eta_s === undefined}
								<span class="eta-unavail">unavail.</span>
							{:else if info?.eta_s != null}
								<span class="eta-label">hist.</span>
								<span class="eta-value">{fmtDuration(info.eta_s)}</span>
								{@const bounds = fmtBounds(info.eta_s, info.eta_min_s, info.eta_max_s)}
								{#if bounds}
									<span class="eta-bounds">{bounds}</span>
								{/if}
								{#if info.confidence != null}
									<span class="conf-badge {confClass(info.confidence)}"
										>{confLabel(info.confidence)}</span
									>
								{/if}
							{/if}
						</div>
					{/if}
				</div>
			{/each}

			<!-- Endpoint section -->
			{#if $routeEndpoints}
				<div class="divider thin"></div>
				<div class="endpoints">
					<div class="ep-row" class:editing={$editingEndpoint === 'start'}>
						<span class="ep-dot ep-start material-icons">radio_button_checked</span>
						<span class="ep-coord">{fmtCoord($routeEndpoints.start)}</span>
						<button
							class="ep-edit-btn"
							class:active={$editingEndpoint === 'start'}
							on:click={() => startEditEndpoint('start')}
							title="Change start point"
							aria-label="Edit start point"
						>
							<span class="material-icons"
								>{$editingEndpoint === 'start' ? 'close' : 'edit_location'}</span
							>
						</button>
					</div>
					<div class="ep-connector"></div>
					<div class="ep-row" class:editing={$editingEndpoint === 'end'}>
						<span class="ep-dot ep-end material-icons">place</span>
						<span class="ep-coord">{fmtCoord($routeEndpoints.end)}</span>
						<button
							class="ep-edit-btn"
							class:active={$editingEndpoint === 'end'}
							on:click={() => startEditEndpoint('end')}
							title="Change end point"
							aria-label="Edit end point"
						>
							<span class="material-icons"
								>{$editingEndpoint === 'end' ? 'close' : 'edit_location'}</span
							>
						</button>
					</div>
				</div>
			{/if}

			<!-- Map-click hint when editing an endpoint -->
			{#if editingHint}
				<div class="editing-hint">
					<span class="material-icons hint-icon">touch_app</span>
					{editingHint}
				</div>
			{/if}
		</div>
	{/if}
{/if}

<style>
	.route-panel {
		position: absolute;
		z-index: 1100;
		background: var(--km-glass);
		backdrop-filter: blur(6px);
		border: 1px solid var(--km-tint-10);
		border-radius: 10px;
		padding: 8px 12px 12px;
		min-width: 220px;
		max-width: 260px;
		box-shadow: 0 4px 20px var(--km-shadow-50);
		font-size: 13px;
		color: var(--km-text);
		user-select: none;
		cursor: grab;
		touch-action: none;
	}

	.route-panel.inline {
		position: static;
		min-width: 0;
		max-width: none;
		padding: 0;
		background: transparent;
		backdrop-filter: none;
		border: none;
		border-radius: 0;
		box-shadow: none;
		cursor: default;
		touch-action: auto;
	}

	.route-panel.dragging,
	.route-chip.dragging {
		cursor: grabbing;
		box-shadow: 0 8px 32px var(--km-shadow-70);
	}

	/* ── Header ─────────────────────────────────────────────────────────────── */
	.panel-header {
		display: flex;
		align-items: center;
		gap: 4px;
		margin-bottom: 10px;
		cursor: grab;
	}
	.route-panel.dragging .panel-header {
		cursor: grabbing;
	}

	.drag-hint {
		font-size: 16px;
		color: var(--km-text-faint-5);
		flex-shrink: 0;
	}

	.header-label {
		flex: 1;
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.07em;
		color: var(--km-text-dim);
	}

	/* Compact profile indicator shown in header when settings collapsed */
	.compact-profile-btn {
		position: relative;
		display: flex;
		align-items: center;
		background: var(--km-wash-gblue-18);
		border: 1px solid var(--km-wash-gblue-40);
		border-radius: 5px;
		cursor: pointer;
		color: var(--km-blue-mid);
		padding: 3px 5px;
		line-height: 1;
		flex-shrink: 0;
	}
	.compact-profile-btn .material-icons {
		font-size: 16px;
	}

	/* Small dot indicating alternatives are on */
	.alt-pip {
		position: absolute;
		top: -3px;
		right: -3px;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--km-blue-mid);
		border: 1px solid var(--km-glass);
	}

	.chevron-btn {
		background: none;
		border: none;
		cursor: pointer;
		color: var(--km-text-faint-4);
		padding: 0;
		display: flex;
		align-items: center;
		flex-shrink: 0;
		transition: color 0.15s;
	}
	.chevron-btn:hover {
		color: var(--km-text-5);
	}
	.chevron-btn .material-icons {
		font-size: 18px;
	}

	.minimize-btn {
		background: none;
		border: none;
		cursor: pointer;
		color: var(--km-text-faint-4);
		padding: 0;
		display: flex;
		align-items: center;
		flex-shrink: 0;
		transition: color 0.15s;
		/* align the minimize bar icon visually */
		padding-bottom: 4px;
	}
	.minimize-btn:hover {
		color: var(--km-text-5);
	}
	.minimize-btn .material-icons {
		font-size: 18px;
	}

	.close-btn {
		background: none;
		border: none;
		cursor: pointer;
		color: var(--km-text-faint-3);
		padding: 0;
		display: flex;
		align-items: center;
		line-height: 1;
		transition: color 0.15s;
	}
	.close-btn:hover {
		color: var(--km-danger-text);
	}
	.close-btn .material-icons {
		font-size: 16px;
	}

	/* ── Minimized restore chip ─────────────────────────────────────────────── */
	.route-chip {
		position: absolute;
		z-index: 1100;
		display: flex;
		align-items: center;
		gap: 6px;
		background: var(--km-glass);
		backdrop-filter: blur(6px);
		border: 1px solid var(--km-tint-10);
		border-radius: 20px;
		padding: 6px 8px 6px 10px;
		cursor: pointer;
		user-select: none;
		box-shadow: 0 2px 12px var(--km-shadow-50);
		transition: background 0.15s;
	}
	.route-chip:hover {
		background: var(--km-glass-hover);
	}

	.chip-icon {
		font-size: 16px;
		color: var(--km-blue-mid);
	}

	.chip-time {
		font-size: 13px;
		font-weight: 600;
		color: var(--km-text);
		white-space: nowrap;
	}

	.chip-clear-btn {
		background: none;
		border: none;
		cursor: pointer;
		color: var(--km-text-faint-4);
		padding: 2px;
		display: flex;
		align-items: center;
		border-radius: 50%;
		transition:
			color 0.15s,
			background 0.15s;
	}
	.chip-clear-btn:hover {
		color: var(--km-danger-text);
		background: var(--km-tint-05);
	}
	.chip-clear-btn .material-icons {
		font-size: 14px;
	}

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
		background: var(--km-tint-05);
		border: 1px solid var(--km-tint-10);
		border-radius: 6px;
		color: var(--km-text-dim);
		cursor: pointer;
		font-family: inherit;
		font-size: 10px;
		font-weight: 500;
		transition:
			background 0.15s,
			color 0.15s,
			border-color 0.15s;
	}
	.profile-btn .material-icons {
		font-size: 18px;
	}
	.profile-label {
		font-size: 10px;
	}

	.profile-btn:hover:not(:disabled) {
		background: var(--km-tint-10);
		color: var(--km-text-2);
	}
	.profile-btn.active {
		background: var(--km-wash-gblue-25);
		border-color: var(--km-wash-gblue-60);
		color: var(--km-blue-mid);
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
	}

	.row-label {
		font-size: 12px;
		color: var(--km-text-dim);
	}

	.toggle-btn {
		position: relative;
		width: 36px;
		height: 20px;
		border-radius: 10px;
		background: var(--km-tint-15);
		border: none;
		cursor: pointer;
		padding: 0;
		transition: background 0.2s;
		flex-shrink: 0;
	}
	.toggle-btn.on {
		background: var(--km-wash-gblue-70);
	}
	.toggle-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.toggle-thumb {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--km-thumb);
		box-shadow: 0 1px 3px var(--km-shadow-40);
		transition: transform 0.2s;
	}
	.toggle-btn.on .toggle-thumb {
		transform: translateX(16px);
	}

	/* ── Divider ────────────────────────────────────────────────────────────── */
	.divider {
		height: 1px;
		background: var(--km-tint-10);
		margin: 10px 0;
	}
	.divider.thin {
		margin: 8px 0;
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
		color: var(--km-text);
	}
	.distance {
		font-size: 11px;
		color: var(--km-text-faint-2);
	}

	/* ── ETA column ─────────────────────────────────────────────────────────── */
	.eta-col {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
		min-width: 66px;
	}

	.eta-fetching {
		font-size: 11px;
		color: var(--km-text-faint-4);
		font-style: italic;
	}
	.eta-unavail {
		font-size: 11px;
		color: var(--km-text-faint-4);
		font-style: italic;
	}
	.eta-label {
		font-size: 10px;
		color: var(--km-text-faint-3);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.eta-value {
		font-size: 13px;
		font-weight: 600;
		color: var(--km-text-3);
	}

	.eta-bounds {
		font-size: 10px;
		color: var(--km-text-cool-slate);
		letter-spacing: 0.02em;
		white-space: nowrap;
	}

	.conf-badge {
		font-size: 10px;
		font-weight: 600;
		padding: 1px 4px;
		border-radius: 3px;
	}
	.conf-badge.high {
		background: var(--km-wash-conf-high);
		color: var(--km-ok-soft);
	}
	.conf-badge.med {
		background: var(--km-wash-conf-med);
		color: var(--km-warn-mid);
	}
	.conf-badge.low {
		background: var(--km-wash-conf-low);
		color: var(--km-danger-text);
	}

	/* ── Endpoint section ───────────────────────────────────────────────────── */
	.endpoints {
		display: flex;
		flex-direction: column;
		gap: 0;
	}

	.ep-row {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 3px 0;
		border-radius: 5px;
		transition: background 0.15s;
	}
	.ep-row.editing {
		background: var(--km-wash-gblue-135);
		padding: 3px 4px;
		margin: 0 -4px;
	}

	.ep-dot {
		font-size: 14px;
		flex-shrink: 0;
		width: 16px;
		text-align: center;
	}
	.ep-start {
		color: var(--km-cta);
	}
	.ep-end {
		color: var(--km-danger-text);
	}

	.ep-connector {
		width: 1px;
		height: 8px;
		background: var(--km-tint-15);
		margin: 0 7px;
		flex-shrink: 0;
	}

	.ep-coord {
		flex: 1;
		font-size: 11px;
		color: var(--km-text-faint);
		font-variant-numeric: tabular-nums;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Large tap target for mobile — the icon is 14px but hit area is 44px */
	.ep-edit-btn {
		background: none;
		border: none;
		cursor: pointer;
		color: var(--km-text-faint-4);
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		/* visual padding keeps icon centred; negative margin reclaims layout space */
		padding: 14px;
		margin: -14px -14px -14px 0;
		transition: color 0.15s;
	}
	.ep-edit-btn .material-icons {
		font-size: 16px;
	}
	.ep-edit-btn:hover {
		color: var(--km-text-5);
	}
	.ep-edit-btn.active {
		color: var(--km-blue-mid);
	}

	/* ── Map-click hint ─────────────────────────────────────────────────────── */
	.editing-hint {
		display: flex;
		align-items: center;
		gap: 5px;
		margin-top: 8px;
		padding: 6px 8px;
		background: var(--km-wash-gblue-135);
		border: 1px solid var(--km-wash-gblue-30);
		border-radius: 6px;
		font-size: 11px;
		color: var(--km-blue-mid);
		animation: pulse-border 1.5s ease-in-out infinite;
	}

	.hint-icon {
		font-size: 14px;
	}

	@keyframes pulse-border {
		0%,
		100% {
			border-color: var(--km-wash-gblue-30);
		}
		50% {
			border-color: var(--km-wash-gblue-70);
		}
	}
</style>
