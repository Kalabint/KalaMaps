<!-- Token-gated PUBLIC track view. Reuses the trip-replay rendering stack — MapShell
     + a speed-coloured DeckGL 3D track + VehicleGauges (Tempo) — but with NO app
     chrome (no SidebarLayout / BottomMenu / DatePanel): just the map, a top info
     bar, and the gauge. Data comes from /tripshare/<token>/track (Traccar-direct); a live
     WebSocket (?token=…) tops up the latest fix, with a poll fallback if it drops.

     No ViewportManager: this chromeless view has no viewState store / URL sync or
     follow to keep in sync, so it drives the camera directly (fitBounds / flyTo),
     the same call-out the /demo route makes. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { page } from '$app/state';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import { turboColor } from '$lib/utils/colormap';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// One fix on the track. Speed is km/h (the /track endpoint already converts;
	// live WS frames are Traccar-native knots and get converted on ingest below).
	interface Pos {
		ts: number;
		lat: number;
		lng: number;
		speed: number;
		course: number;
	}

	const POLL_MS = 15_000;
	const WS_RETRY_MS = 5_000;
	// Live appends grow the track unboundedly on a long-running share; cap it and
	// drop the oldest fixes past the cap (the initial /track load is already ≤1500).
	const MAX_POINTS = 5_000;
	const LIVE_AGE_MS = 60_000; // a fix younger than this reads as "live"

	const deviceId = $derived(data.deviceId);
	// Always present for this route (/tripshare/[token]); `?? ''` only satisfies the
	// string|undefined param type — an empty token simply fails validation upstream.
	const shareToken = page.params.token ?? '';

	let map: maplibregl.Map | null = null;
	let positions = $state<Pos[]>([]);
	let failed = $state(false);
	let now = $state(Date.now()); // ticking clock so the "age" label stays fresh

	// Track endpoint is a child of this page's own path — no need to thread the
	// token through: /tripshare/<token> -> /tripshare/<token>/track.
	const trackUrl = (): string =>
		`${(typeof location !== 'undefined' ? location.pathname : '').replace(/\/+$/, '')}/track`;

	// ── Derived data ──────────────────────────────────────────────────────────
	const latest = $derived(positions.length ? positions[positions.length - 1] : null);
	const maxSpeed = $derived(Math.max(1, ...positions.map((p) => p.speed)));
	const gaugeSpeed = $derived(latest ? Math.round(latest.speed) : null);

	const ageMs = $derived(latest ? Math.max(0, now - latest.ts) : null);
	const isLive = $derived(ageMs !== null && ageMs < LIVE_AGE_MS);
	const ageLabel = $derived(ageMs === null ? '' : isLive ? 'live' : formatAge(ageMs));

	const stats = $derived.by(() => {
		if (positions.length === 0) return null;
		let dist = 0;
		let sumSpeed = 0;
		let maxSp = 0;
		for (let i = 0; i < positions.length; i++) {
			const p = positions[i];
			sumSpeed += p.speed;
			if (p.speed > maxSp) maxSp = p.speed;
			if (i > 0) dist += haversineKm(positions[i - 1], p);
		}
		return {
			distanceKm: dist,
			durationMs: positions[positions.length - 1].ts - positions[0].ts,
			count: positions.length,
			avgSpeed: sumSpeed / positions.length,
			maxSpeed: maxSp
		};
	});

	const windowLabel = $derived(
		`${fmtStamp(new Date(data.viewFrom).getTime())} – ${
			data.viewTo ? fmtStamp(new Date(data.viewTo).getTime()) : 'live'
		}`
	);

	// ── Deck.GL layers (same speed→turbo colouring as trip-replay) ─────────────
	const pathSegments = $derived(
		positions.length < 2
			? []
			: positions.slice(0, -1).map((p, i) => ({
					path: [
						[p.lng, p.lat],
						[positions[i + 1].lng, positions[i + 1].lat]
					],
					speed: p.speed
				}))
	);

	const deckLayerConfigs = $derived(
		positions.length < 2
			? []
			: [
					{
						id: 'track',
						type: 'PathLayer',
						visible: true,
						pickable: false,
						props: {
							data: pathSegments,
							getPath: (d: { path: number[][] }) => d.path,
							getColor: (d: { speed: number }) => {
								const [r, g, b] = turboColor(d.speed / maxSpeed);
								return [r, g, b, 220];
							},
							getWidth: 4,
							widthMinPixels: 3,
							widthMaxPixels: 28,
							capRounded: true,
							jointRounded: true
						},
						updateTriggers: { getColor: [maxSpeed, positions.length] }
					},
					...(latest
						? [
								{
									id: 'latest',
									type: 'ScatterplotLayer',
									visible: true,
									pickable: false,
									props: {
										data: [latest],
										getPosition: (d: Pos) => [d.lng, d.lat],
										getRadius: 8,
										getFillColor: [255, 255, 255, 255],
										getLineColor: [10, 132, 255, 235],
										stroked: true,
										lineWidthMinPixels: 2,
										radiusMinPixels: 6,
										radiusMaxPixels: 16
									},
									updateTriggers: { getPosition: [latest.lat, latest.lng] }
								}
							]
						: [])
				]
	);

	// ── Camera ─────────────────────────────────────────────────────────────────
	const initialViewState = { longitude: 0, latitude: 20, zoom: 1, pitch: 0, bearing: 0 };

	function fitToTrack(): void {
		if (!map || positions.length === 0) return;
		if (positions.length === 1) {
			const p = positions[0];
			// eslint-disable-next-line no-restricted-syntax -- chromeless view, no ViewportManager (see file header)
			map.jumpTo({ center: [p.lng, p.lat], zoom: 14, pitch: 45 });
			return;
		}
		const lngs = positions.map((p) => p.lng);
		const lats = positions.map((p) => p.lat);
		const bounds = new maplibregl.LngLatBounds(
			[Math.min(...lngs), Math.min(...lats)],
			[Math.max(...lngs), Math.max(...lats)]
		);
		// Fit AND tilt in one move so the track reads as a 3D ribbon from the start.
		// eslint-disable-next-line no-restricted-syntax -- chromeless view, no ViewportManager (see file header)
		map.fitBounds(bounds, { padding: 60, maxZoom: 15, pitch: 45, duration: 0 });
	}

	function flyToLatest(): void {
		if (!map || !latest) return;
		// eslint-disable-next-line no-restricted-syntax -- chromeless view, no ViewportManager (see file header)
		map.flyTo({
			center: [latest.lng, latest.lat],
			zoom: Math.max(map.getZoom(), 15),
			pitch: 45,
			duration: 800
		});
	}

	// ── Data load (initial + poll fallback) ─────────────────────────────────────
	async function loadTrack(fit: boolean): Promise<void> {
		try {
			const res = await fetch(trackUrl(), { cache: 'no-store' });
			if (!res.ok) {
				failed = true;
				return;
			}
			failed = false;
			const body = await res.json();
			const raw: {
				latitude: number;
				longitude: number;
				fixTime: string;
				speed?: number;
				course?: number;
			}[] = body.positions ?? [];
			positions = raw
				.map((p) => ({
					ts: new Date(p.fixTime).getTime(),
					lat: p.latitude,
					lng: p.longitude,
					speed: p.speed ?? 0,
					course: p.course ?? 0
				}))
				.filter((p) => Number.isFinite(p.ts))
				.sort((a, b) => a.ts - b.ts);
			now = Date.now();
			if (fit) fitToTrack();
		} catch {
			failed = true;
		}
	}

	// ── Live WebSocket (?token=…) with poll fallback ────────────────────────────
	let ws: WebSocket | null = null;
	let wsRetry: ReturnType<typeof setTimeout> | null = null;
	let poll: ReturnType<typeof setInterval> | null = null;
	let destroyed = false;

	function wsUrl(): string {
		const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
		return `${proto}//${location.host}/ws/traccar?token=${encodeURIComponent(shareToken)}`;
	}

	function ingestFrame(text: string): void {
		let frame: { positions?: unknown };
		try {
			frame = JSON.parse(text);
		} catch {
			return;
		}
		const list = Array.isArray(frame.positions) ? frame.positions : [];
		if (list.length === 0) return;
		let lastTs = positions.length ? positions[positions.length - 1].ts : -Infinity;
		const additions: Pos[] = [];
		for (const p of list as Record<string, unknown>[]) {
			if (Number(p.deviceId) !== deviceId) continue;
			const lat = Number(p.latitude);
			const lng = Number(p.longitude);
			if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
			const ts = p.fixTime ? new Date(String(p.fixTime)).getTime() : Date.now();
			if (!Number.isFinite(ts) || ts <= lastTs) continue;
			additions.push({
				ts,
				lat,
				lng,
				// Live frames are Traccar-native → speed in KNOTS.
				speed: (Number(p.speed) || 0) * KNOTS_TO_KMH,
				course: Number(p.course) || 0
			});
			lastTs = ts;
		}
		if (additions.length === 0) return;
		let merged = [...positions, ...additions];
		if (merged.length > MAX_POINTS) merged = merged.slice(merged.length - MAX_POINTS);
		positions = merged;
		now = Date.now();
	}

	function startPoll(): void {
		if (poll || destroyed) return;
		poll = setInterval(() => void loadTrack(false), POLL_MS);
	}
	function stopPoll(): void {
		if (poll) {
			clearInterval(poll);
			poll = null;
		}
	}
	function scheduleReconnect(): void {
		if (destroyed || wsRetry) return;
		wsRetry = setTimeout(() => {
			wsRetry = null;
			connectWs();
		}, WS_RETRY_MS);
	}

	function connectWs(): void {
		if (destroyed) return;
		try {
			ws = new WebSocket(wsUrl());
		} catch {
			startPoll();
			scheduleReconnect();
			return;
		}
		ws.onopen = () => stopPoll(); // live via WS → no need to poll
		ws.onmessage = (e: MessageEvent) => {
			if (typeof e.data === 'string') ingestFrame(e.data);
			else if (e.data instanceof Blob) void e.data.text().then(ingestFrame);
		};
		ws.onerror = () => {
			try {
				ws?.close();
			} catch {
				/* already closing */
			}
		};
		ws.onclose = () => {
			ws = null;
			startPoll(); // fall back to polling while the socket is down
			scheduleReconnect();
		};
	}

	// ── Lifecycle ────────────────────────────────────────────────────────────────
	function onMapReady(m: maplibregl.Map): () => void {
		map = m;
		m.on('load', () => {
			m.resize();
			void loadTrack(true).then(() => connectWs());
		});
		return () => {
			map = null;
		};
	}

	onMount(() => {
		const tick = setInterval(() => (now = Date.now()), 10_000);
		return () => {
			destroyed = true;
			clearInterval(tick);
			stopPoll();
			if (wsRetry) clearTimeout(wsRetry);
			ws?.close();
			ws = null;
		};
	});

	// ── Formatters ───────────────────────────────────────────────────────────────
	function haversineKm(a: Pos, b: Pos): number {
		const R = 6371;
		const dLat = ((b.lat - a.lat) * Math.PI) / 180;
		const dLng = ((b.lng - a.lng) * Math.PI) / 180;
		const s =
			Math.sin(dLat / 2) ** 2 +
			Math.cos((a.lat * Math.PI) / 180) *
				Math.cos((b.lat * Math.PI) / 180) *
				Math.sin(dLng / 2) ** 2;
		return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
	}

	function formatAge(ms: number): string {
		const s = Math.floor(ms / 1000);
		if (s < 60) return 'live';
		const m = Math.floor(s / 60);
		if (m < 60) return `vor ${m} min`;
		const h = Math.floor(m / 60);
		if (h < 24) return `vor ${h} Std`;
		return `vor ${Math.floor(h / 24)} Tg`;
	}

	function formatDuration(ms: number): string {
		const s = Math.floor(ms / 1000);
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		if (h > 0) return `${h} Std ${m} min`;
		if (m > 0) return `${m} min`;
		return `${s} s`;
	}

	function fmtStamp(ts: number): string {
		return new Date(ts).toLocaleString('de-DE', {
			day: '2-digit',
			month: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

<svelte:head>
	<title>KalaMaps — Gerät {deviceId}</title>
</svelte:head>

<MapShell {initialViewState} onmapready={onMapReady}>
	{#snippet overlay(m)}
		{#if m}
			<DeckGLOverlay map={m} layerConfigs={deckLayerConfigs} />
		{/if}
		<VehicleGauges speed={gaugeSpeed} />
	{/snippet}

	<div
		class="topbar"
		role="button"
		tabindex="0"
		title="Zur letzten Position springen"
		onclick={flyToLatest}
		onkeydown={(e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				flyToLatest();
			}
		}}
	>
		<div class="lead">
			<div class="lead-label">Letzter Fix</div>
			<div class="lead-value">
				<span class="dot" class:live={isLive}></span>
				<span class="stamp">{latest ? fmtStamp(latest.ts) : '–'}</span>
				<span class="age" class:live={isLive}>{ageLabel}</span>
			</div>
		</div>

		{#if stats}
			<div class="chips">
				<div class="chip">
					<span class="val">{stats.distanceKm.toFixed(1)}</span><span class="lbl">km</span>
				</div>
				<div class="chip">
					<span class="val">{formatDuration(stats.durationMs)}</span><span class="lbl">Dauer</span>
				</div>
				<div class="chip">
					<span class="val">{stats.count.toLocaleString('de-DE')}</span><span class="lbl"
						>Punkte</span
					>
				</div>
				<div class="chip">
					<span class="val">{Math.round(stats.avgSpeed)}</span><span class="lbl">Ø km/h</span>
				</div>
				<div class="chip">
					<span class="val">{Math.round(stats.maxSpeed)}</span><span class="lbl">Max km/h</span>
				</div>
			</div>
		{/if}

		<div class="meta">
			<span class="window">{windowLabel}</span>
			{#if failed}
				<span class="warn">Daten nicht verfügbar</span>
			{:else if stats === null}
				<span class="muted">keine Positionen</span>
			{/if}
		</div>
	</div>
</MapShell>

<style>
	.topbar {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 16px;
		flex-wrap: wrap;
		padding: 9px 14px;
		box-sizing: border-box;
		background: rgba(12, 14, 18, 0.78);
		color: rgba(255, 255, 255, 0.95);
		font:
			500 13px/1.25 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		cursor: pointer;
		user-select: none;
	}
	.topbar:hover {
		background: rgba(16, 19, 24, 0.86);
	}

	.lead {
		display: flex;
		flex-direction: column;
		gap: 1px;
		flex-shrink: 0;
	}
	.lead-label {
		font-size: 10px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: rgba(255, 255, 255, 0.5);
	}
	.lead-value {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.stamp {
		font-size: 17px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: rgba(255, 255, 255, 0.35);
		flex-shrink: 0;
	}
	.dot.live {
		background: #34d15b;
		box-shadow: 0 0 0 0 rgba(52, 209, 91, 0.6);
		animation: pulse 1.8s ease-out infinite;
	}
	.age {
		font-size: 12px;
		color: rgba(255, 255, 255, 0.6);
	}
	.age.live {
		color: #34d15b;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.chips {
		display: flex;
		gap: 8px;
		flex: 1 1 auto;
		flex-wrap: nowrap;
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
		scrollbar-width: none;
	}
	.chips::-webkit-scrollbar {
		display: none;
	}
	.chip {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1px;
		padding: 4px 10px;
		border-radius: 7px;
		background: rgba(255, 255, 255, 0.07);
		flex-shrink: 0;
	}
	.chip .val {
		font-size: 14px;
		font-weight: 700;
		line-height: 1.1;
		font-variant-numeric: tabular-nums;
	}
	.chip .lbl {
		font-size: 10px;
		color: rgba(255, 255, 255, 0.55);
		white-space: nowrap;
	}

	.meta {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
		margin-left: auto;
		flex-shrink: 0;
	}
	.window {
		font-size: 11px;
		color: rgba(255, 255, 255, 0.45);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.meta .warn {
		font-size: 11px;
		color: #ff8a80;
	}
	.meta .muted {
		font-size: 11px;
		color: rgba(255, 255, 255, 0.6);
	}

	@keyframes pulse {
		0% {
			box-shadow: 0 0 0 0 rgba(52, 209, 91, 0.55);
		}
		70% {
			box-shadow: 0 0 0 7px rgba(52, 209, 91, 0);
		}
		100% {
			box-shadow: 0 0 0 0 rgba(52, 209, 91, 0);
		}
	}

	/* Narrow screens: stack the lead above a horizontally-scrollable chip row and
	   drop the secondary window/meta line to the far side without forcing width. */
	@media (max-width: 640px) {
		.topbar {
			gap: 8px 12px;
			padding: 8px 12px;
		}
		.stamp {
			font-size: 15px;
		}
		.meta {
			order: 3;
			flex-basis: 100%;
			flex-direction: row;
			justify-content: space-between;
			align-items: center;
		}
	}
</style>
