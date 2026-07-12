<!-- Token-gated PUBLIC track view. Reuses the trip-replay rendering stack — MapShell
     + a speed-coloured DeckGL 3D track + VehicleGauges (Tempo) — but with NO app
     chrome (no SidebarLayout / BottomMenu / DatePanel): just the map, a top info
     bar, and the gauge. Data comes from /tripshare/<token>/track (Traccar-direct); a live
     WebSocket (?token=…) tops up the latest fix, with a poll fallback if it drops.

     No ViewportManager: this chromeless view has no viewState store / URL sync or
     follow to keep in sync, so it drives the camera directly (fitBounds / flyTo),
     the same call-out the /demo route makes. Follow-mode rotation reuses the
     store-free HeadingSpring extracted from the VM, so heading-up here matches
     the app's follow camera without dragging in its stores. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { page } from '$app/state';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import { turboColor } from '$lib/utils/colormap';
	import { HeadingSpring } from '$lib/utils/viewport/headingSpring';
	import { bearingBetween } from '$lib/utils/follow/followEngine';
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
		alt: number;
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
	// True from page open until the FIRST /track fetch settles (ok or fail); drives
	// the centred "lädt…" state so the user sees activity before any data arrives.
	let loading = $state(true);
	let now = $state(Date.now()); // ticking clock so the "age" label stays fresh

	// Height/elevation + speed graph — off by default, shown on toggle.
	let showGraph = $state(false);
	// Follow: when on, the camera recenters on the current point (live or scrubbed).
	// Engaged by the LIVE button; the user's own pan/zoom turns it off (user-first).
	let followMode = $state(false);

	// Timeline scrubbing. scrubTs === null → LIVE (follow the latest fix); a number
	// pins the marker/gauge to the nearest fix at/under that time. `dragging` gates
	// pointermove so only an active drag scrubs.
	let scrubTs = $state<number | null>(null);
	let dragging = $state(false);
	let timelineEl = $state<HTMLDivElement | null>(null);

	// Refs for offsetting the map controls below the top bar (scoped to this page).
	let topbarEl: HTMLDivElement;
	let mapEl: HTMLDivElement | null = null;

	// Track endpoint is a child of this page's own path — no need to thread the
	// token through: /tripshare/<token> -> /tripshare/<token>/track.
	const trackUrl = (): string =>
		`${(typeof location !== 'undefined' ? location.pathname : '').replace(/\/+$/, '')}/track`;

	// ── Derived data ──────────────────────────────────────────────────────────
	const latest = $derived(positions.length ? positions[positions.length - 1] : null);
	const maxSpeed = $derived(Math.max(1, ...positions.map((p) => p.speed)));

	// ── Timeline ↔ position ─────────────────────────────────────────────────────
	// Domain = the fix time-range [first fix … latest fix]; the latest fix is the
	// "live" point at the far right. Each new WS fix pushes `domainEnd` out, so a
	// live playhead stays pinned right while a scrubbed one keeps its absolute time.
	const domainStart = $derived(
		positions.length ? positions[0].ts : new Date(data.viewFrom).getTime()
	);
	const domainEnd = $derived(latest ? latest.ts : now);

	// Nearest fix to the scrub time (binary search over ts-sorted positions);
	// LIVE → the last fix.
	const selectedIndex = $derived.by(() => {
		if (positions.length === 0) return -1;
		if (scrubTs === null) return positions.length - 1;
		const t = scrubTs;
		let lo = 0;
		let hi = positions.length - 1;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (positions[mid].ts < t) lo = mid + 1;
			else hi = mid;
		}
		// `lo` is the first fix ≥ t; pick whichever of lo / lo-1 is closer in time.
		if (lo > 0 && Math.abs(positions[lo - 1].ts - t) <= Math.abs(positions[lo].ts - t))
			return lo - 1;
		return lo;
	});
	const selectedPos = $derived(selectedIndex >= 0 ? positions[selectedIndex] : null);
	const isScrubbing = $derived(scrubTs !== null);
	const playheadFrac = $derived.by(() => {
		if (positions.length === 0 || scrubTs === null) return 1;
		const span = Math.max(1, domainEnd - domainStart);
		return Math.min(1, Math.max(0, (scrubTs - domainStart) / span));
	});

	// Gauge follows the scrubbed fix while scrubbing, else the latest fix.
	const gaugeSpeed = $derived(selectedPos ? Math.round(selectedPos.speed) : null);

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
					...(selectedPos
						? [
								{
									id: 'marker',
									type: 'ScatterplotLayer',
									visible: true,
									pickable: false,
									props: {
										data: [selectedPos],
										getPosition: (d: Pos) => [d.lng, d.lat],
										getRadius: 8,
										getFillColor: [255, 255, 255, 255],
										// Amber while scrubbing a past fix; blue when tracking live.
										getLineColor: isScrubbing ? [255, 159, 10, 235] : [10, 132, 255, 235],
										stroked: true,
										lineWidthMinPixels: 2,
										radiusMinPixels: 6,
										radiusMaxPixels: 16
									},
									updateTriggers: {
										getPosition: [selectedPos.lat, selectedPos.lng],
										getLineColor: [isScrubbing]
									}
								}
							]
						: [])
				]
	);

	// ── Elevation + speed graph ──────────────────────────────────────────────────
	// Split so panning (which only moves the zoom window) never re-runs the per-point
	// haversine: `graphBase` = cumulative distance + full x-domain, recomputed only
	// when `positions` changes; `graphData` = the WINDOWED polylines + axis range for
	// the current zoom, recomputed on zoom/pan.
	//
	// The zoom window is held in DISPLAYED-x units — cumulative km when the track has
	// real distance, else point index. null = auto full range, so an un-zoomed graph
	// keeps following live growth as new fixes arrive.
	let zoomLo = $state<number | null>(null);
	let zoomHi = $state<number | null>(null);
	const isGraphZoomed = $derived(zoomLo !== null || zoomHi !== null);

	const graphBase = $derived.by(() => {
		const n = positions.length;
		if (n < 2) return null;
		const xs = new Array<number>(n);
		let cum = 0;
		for (let i = 0; i < n; i++) {
			if (i > 0) cum += haversineKm(positions[i - 1], positions[i]);
			xs[i] = cum;
		}
		const totalKm = cum;
		const useDist = totalKm > 0.05; // ~stationary track → index the x-axis instead
		return { n, xs, totalKm, useDist, domainMax: useDist ? totalKm : n - 1 };
	});

	// Fixed 320×120 viewBox; the panel stretches it to width via preserveAspectRatio.
	const GRAPH_W = 320;
	const GRAPH_H = 120;
	const GRAPH_PADX = 6;
	const GRAPH_PADY = 10;
	const graphData = $derived.by(() => {
		const base = graphBase;
		if (!base) return null;
		const { n, xs, totalKm, useDist, domainMax } = base;
		const dxOf = (i: number) => (useDist ? xs[i] : i);
		// Effective visible window, clamped to the domain with a floored minimum span
		// (caps zoom at ~200×) so it can never invert or collapse to a point.
		const minSpan = Math.max(domainMax * 0.005, useDist ? 0.01 : 1);
		let dxLo = zoomLo ?? 0;
		let dxHi = zoomHi ?? domainMax;
		dxLo = Math.max(0, Math.min(dxLo, domainMax - minSpan));
		dxHi = Math.max(dxLo + minSpan, Math.min(dxHi, domainMax));
		const dxSpan = dxHi - dxLo;
		// First/last point inside the window; pad one either side so the lines enter
		// and leave the plot edges instead of stopping short.
		let first = -1;
		let last = -1;
		for (let i = 0; i < n; i++) {
			const dx = dxOf(i);
			if (dx >= dxLo && dx <= dxHi) {
				if (first < 0) first = i;
				last = i;
			}
		}
		if (first < 0) {
			first = 0;
			last = n - 1;
		}
		const iLo = Math.max(0, first - 1);
		const iHi = Math.min(n - 1, last + 1);
		// y-range fits the rendered slice, so zooming a flat stretch still fills height.
		let minAlt = Infinity;
		let maxAlt = -Infinity;
		let maxSp = 0;
		for (let i = iLo; i <= iHi; i++) {
			const a = positions[i].alt;
			if (a < minAlt) minAlt = a;
			if (a > maxAlt) maxAlt = a;
			if (positions[i].speed > maxSp) maxSp = positions[i].speed;
		}
		if (!Number.isFinite(minAlt)) {
			minAlt = 0;
			maxAlt = 0;
		}
		const spTop = Math.max(1, maxSp);
		const altSpan = Math.max(1, maxAlt - minAlt);
		const plotW = GRAPH_W - 2 * GRAPH_PADX;
		const plotH = GRAPH_H - 2 * GRAPH_PADY;
		const xAt = (i: number) => GRAPH_PADX + ((dxOf(i) - dxLo) / dxSpan) * plotW;
		const yAlt = (v: number) => GRAPH_PADY + (1 - (v - minAlt) / altSpan) * plotH;
		const ySp = (v: number) => GRAPH_PADY + (1 - v / spTop) * plotH;
		let altLine = '';
		let spLine = '';
		for (let i = iLo; i <= iHi; i++) {
			const sep = i > iLo ? ' ' : '';
			altLine += `${sep}${xAt(i).toFixed(1)},${yAlt(positions[i].alt).toFixed(1)}`;
			spLine += `${sep}${xAt(i).toFixed(1)},${ySp(positions[i].speed).toFixed(1)}`;
		}
		return {
			W: GRAPH_W,
			H: GRAPH_H,
			padX: GRAPH_PADX,
			plotW,
			altLine,
			spLine,
			minAlt,
			maxAlt,
			maxSp: spTop,
			totalKm,
			useDist,
			domainMax,
			dxLo,
			dxHi,
			iLo,
			iHi,
			dxOf,
			xAt
		};
	});

	// Vertical cursor on the graph, tied to the timeline's selected fix — shown only
	// while that fix falls inside the current zoom window.
	const graphCursorX = $derived.by(() => {
		const gd = graphData;
		if (!gd || selectedIndex < gd.iLo || selectedIndex > gd.iHi) return null;
		const dx = gd.dxOf(selectedIndex);
		if (dx < gd.dxLo - 1e-9 || dx > gd.dxHi + 1e-9) return null;
		return gd.xAt(selectedIndex);
	});

	// ── Graph zoom / pan / tap-to-jump ───────────────────────────────────────────
	// Pointer-event driven so one code path covers mouse + touch: two active pointers
	// = pinch-zoom, one moved pointer (when zoomed) = pan, a stationary tap = jump.
	let gpEl = $state<HTMLDivElement | null>(null);
	const gPointers = new Map<number, number>(); // pointerId → clientX
	let gPanLast = 0; // last clientX while panning
	let gPinchLast = 0; // last two-pointer x-distance (px)
	let gDownX = 0;
	let gDownY = 0;
	let gDownT = 0;
	let gMoved = false;
	let gLastTapT = 0; // for double-tap → reset detection
	const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

	// clientX over the plot → position in DISPLAYED-x (km/index) space, honouring the
	// viewBox padding so the mapping matches what's drawn.
	function graphDxAtClientX(clientX: number): number | null {
		const gd = graphData;
		if (!gd || !gpEl) return null;
		const rect = gpEl.getBoundingClientRect();
		const frac = clamp01((clientX - rect.left) / Math.max(1, rect.width));
		const plotFrac = clamp01((frac * gd.W - gd.padX) / gd.plotW);
		return gd.dxLo + plotFrac * (gd.dxHi - gd.dxLo);
	}
	function graphPlotFrac(clientX: number): number {
		const gd = graphData;
		if (!gd || !gpEl) return 0;
		const rect = gpEl.getBoundingClientRect();
		const frac = clamp01((clientX - rect.left) / Math.max(1, rect.width));
		return clamp01((frac * gd.W - gd.padX) / gd.plotW);
	}

	// Commit a window [lo, hi], clamped to the domain; a window ≈ the full domain
	// clears the zoom (back to auto/live-following).
	function setGraphWindow(lo: number, hi: number): void {
		const gd = graphData;
		if (!gd) return;
		const span = Math.min(hi - lo, gd.domainMax);
		if (lo < 0) lo = 0;
		hi = lo + span;
		if (hi > gd.domainMax) {
			hi = gd.domainMax;
			lo = hi - span;
		}
		lo = Math.max(0, lo);
		if (hi - lo >= gd.domainMax - 1e-6) {
			zoomLo = null;
			zoomHi = null;
		} else {
			zoomLo = lo;
			zoomHi = hi;
		}
	}

	// Scale the window span by `factor` around the data point under `pivotClientX`.
	function zoomGraph(pivotClientX: number, factor: number): void {
		const gd = graphData;
		if (!gd) return;
		const pivotDx = graphDxAtClientX(pivotClientX);
		if (pivotDx === null) return;
		const pivotFrac = graphPlotFrac(pivotClientX);
		const minSpan = Math.max(gd.domainMax * 0.005, gd.useDist ? 0.01 : 1);
		const span = Math.min(gd.domainMax, Math.max(minSpan, (gd.dxHi - gd.dxLo) * factor));
		const lo = pivotDx - pivotFrac * span;
		setGraphWindow(lo, lo + span);
	}

	function panGraph(deltaPx: number): void {
		const gd = graphData;
		if (!gd || !gpEl) return;
		const rect = gpEl.getBoundingClientRect();
		const pxPerDx = ((gd.plotW / gd.W) * rect.width) / (gd.dxHi - gd.dxLo);
		const ddx = -deltaPx / Math.max(1e-6, pxPerDx);
		setGraphWindow(gd.dxLo + ddx, gd.dxHi + ddx);
	}

	function resetGraphZoom(): void {
		zoomLo = null;
		zoomHi = null;
	}

	// Tap/click on the graph → nearest fix within the window → scrub the timeline
	// (drives selectedPos + the on-map marker/gauge) AND recentre the map on it.
	function jumpToGraphX(clientX: number): void {
		const gd = graphData;
		const targetDx = graphDxAtClientX(clientX);
		if (!gd || targetDx === null) return;
		let best = gd.iLo;
		let bestD = Infinity;
		for (let i = gd.iLo; i <= gd.iHi; i++) {
			const d = Math.abs(gd.dxOf(i) - targetDx);
			if (d < bestD) {
				bestD = d;
				best = i;
			}
		}
		const p = positions[best];
		if (!p) return;
		scrubTs = p.ts;
		if (map) {
			// eslint-disable-next-line no-restricted-syntax -- chromeless view, no ViewportManager (see file header)
			map.easeTo({ center: [p.lng, p.lat], duration: 600 });
		}
	}

	function graphPointerDown(e: PointerEvent): void {
		if (!graphData) return;
		gpEl?.setPointerCapture?.(e.pointerId);
		gPointers.set(e.pointerId, e.clientX);
		gDownX = e.clientX;
		gDownY = e.clientY;
		gDownT = performance.now();
		gMoved = false;
		if (gPointers.size === 2) {
			const [a, b] = [...gPointers.values()];
			gPinchLast = Math.abs(a - b);
		} else {
			gPanLast = e.clientX;
		}
	}

	function graphPointerMove(e: PointerEvent): void {
		if (!gPointers.has(e.pointerId)) return;
		gPointers.set(e.pointerId, e.clientX);
		if (gPointers.size >= 2) {
			const [a, b] = [...gPointers.values()];
			const dist = Math.abs(a - b);
			if (gPinchLast > 0 && dist > 0) zoomGraph((a + b) / 2, gPinchLast / dist);
			gPinchLast = dist;
			gMoved = true;
			return;
		}
		if (!gMoved && Math.hypot(e.clientX - gDownX, e.clientY - gDownY) > 6) gMoved = true;
		if (gMoved && isGraphZoomed) {
			panGraph(e.clientX - gPanLast);
			gPanLast = e.clientX;
		}
	}

	function graphPointerUp(e: PointerEvent): void {
		gpEl?.releasePointerCapture?.(e.pointerId);
		gPointers.delete(e.pointerId);
		// A stationary, brief press with no pointers left = a tap.
		if (!gMoved && gPointers.size === 0 && performance.now() - gDownT < 350) {
			const t = performance.now();
			if (isGraphZoomed && t - gLastTapT < 300) {
				resetGraphZoom(); // double-tap while zoomed → back to full range
				gLastTapT = 0;
			} else {
				gLastTapT = t;
				jumpToGraphX(gDownX);
			}
		}
		// A finger lifted mid-pinch → re-anchor the pan to the one still down.
		if (gPointers.size === 1) gPanLast = [...gPointers.values()][0];
	}

	function graphWheel(e: WheelEvent): void {
		if (!graphData) return;
		e.preventDefault();
		zoomGraph(e.clientX, e.deltaY > 0 ? 1.2 : 1 / 1.2);
	}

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

	// ── Follow rotation (heading-up) ────────────────────────────────────────────
	// Same critically-damped spring as the app's follow camera (HeadingSpring,
	// extracted from ViewportManager). The spring — and the camera — MUST be driven
	// per animation frame, exactly like the VM, never once per fix. The VM is smooth
	// at ANY fix rate precisely because it decouples the camera from fix arrival: it
	// integrates the spring and moves the camera every RAF toward a continuously-held
	// target. The original /tripshare follow instead ran a $effect per fix that fired
	// easeTo(600 ms) and stepped the spring once — coupling both the recenter and the
	// bearing to fix arrival. That move-pause-move jerks the camera and lets the
	// bearing settle between fixes → laggy at any rate; the fix cadence was never the
	// cause, the per-fix coupling was. So while follow is on we run a
	// requestAnimationFrame loop (the VM / trip-replay shape): step the spring with
	// the small FRAME dt and drive the camera once per frame, so the fix rate no
	// longer matters — the invariant the VM already had.
	const followSpring = new HeadingSpring();
	const FOLLOW_FRAME_DT_MAX_S = 0.1; // per-frame integration cap (mirrors VPM)
	const ROTATE_MIN_DIST_KM = 0.008; // need ≥8 m of travel for a trustworthy heading
	const ROTATE_LOOKBACK = 6; // fixes to search back for that travel — parked jitter never rotates
	const CENTER_TAU_S = 0.35; // exponential center-follow time constant (≈ the spring's)

	// Target heading = TRACK direction: bearing from the nearest earlier fix that is
	// ≥ ROTATE_MIN_DIST_KM away, within the lookback — NOT raw Traccar `course`
	// (0 on a fair share of moving fixes). Null while stationary / at the first fix
	// → the camera holds its current bearing.
	const followHeading = $derived.by(() => {
		const cur = selectedIndex >= 0 ? positions[selectedIndex] : null;
		if (!cur) return null;
		const stop = Math.max(0, selectedIndex - ROTATE_LOOKBACK);
		for (let i = selectedIndex - 1; i >= stop; i--) {
			const prev = positions[i];
			if (haversineKm(prev, cur) >= ROTATE_MIN_DIST_KM)
				return bearingBetween(prev.lat, prev.lng, cur.lat, cur.lng) ?? null;
		}
		return null;
	});

	// Per-frame follow loop, started/stopped by the $effect below. Each frame steps
	// the spring toward followHeading with the FRAME dt (small, capped) so the
	// bearing continuously low-passes across fixes (smooth), exponentially eases the
	// center toward the current fix so it isn't jumpy, and applies BOTH in one
	// camera call — no per-fix easeTo fighting a per-frame turn.
	let followRaf = 0;
	let followPrevFrameMs = 0;
	let followEngaging = true; // first frame after LIVE → one-time zoom-in
	let followCenter: [number, number] | null = null; // eased camera center

	function followFrame(): void {
		// User pan cleared followMode (or the component is tearing down) → stop.
		if (!followMode || !map) {
			followRaf = 0;
			return;
		}
		followRaf = requestAnimationFrame(followFrame);
		const p = selectedPos;
		if (!p) return;

		const nowMs = performance.now();
		const dtS = followPrevFrameMs
			? Math.min((nowMs - followPrevFrameMs) / 1000, FOLLOW_FRAME_DT_MAX_S)
			: 0;
		followPrevFrameMs = nowMs;

		// Ease the center toward the current fix (frame-rate independent). Snap on
		// the engage frame so LIVE recentres immediately.
		const targetC: [number, number] = [p.lng, p.lat];
		if (!followCenter || followEngaging) {
			followCenter = targetC;
		} else {
			const k = 1 - Math.exp(-dtS / CENTER_TAU_S);
			followCenter = [
				followCenter[0] + (targetC[0] - followCenter[0]) * k,
				followCenter[1] + (targetC[1] - followCenter[1]) * k
			];
		}

		// Bearing: step the spring toward the track heading; seed from the current
		// camera bearing so rotation eases in from where it points. Stationary →
		// hold bearing (omit it) and re-seed when movement resumes.
		const heading = followHeading;
		let bearing: number | undefined;
		if (heading !== null) {
			bearing = followSpring.isSeeded
				? followSpring.step(heading, dtS)
				: followSpring.seed(map.getBearing());
		} else {
			followSpring.resetBearing();
		}

		// eslint-disable-next-line no-restricted-syntax -- chromeless view, no ViewportManager (see file header)
		map.jumpTo({
			center: followCenter,
			...(bearing !== undefined ? { bearing } : {}),
			// Engage frame zooms in ONCE; later frames omit zoom so the user's zoom sticks.
			...(followEngaging ? { zoom: Math.max(map.getZoom(), 15) } : {})
		});
		followEngaging = false;
	}

	// Start/stop the loop with followMode. Engaging (LIVE) re-arms the one-time
	// zoom-in and re-seeds the spring; the user's own pan clears followMode
	// (movestart+originalEvent, see onMapReady) → cleanup stops the loop; unmount
	// runs the cleanup too. Leaving follow resets the spring, so re-engaging eases
	// in from wherever the camera then points.
	$effect(() => {
		if (!followMode || !map) return;
		followEngaging = true;
		followPrevFrameMs = 0;
		followCenter = null;
		followSpring.reset();
		followRaf = requestAnimationFrame(followFrame);
		return () => {
			if (followRaf) cancelAnimationFrame(followRaf);
			followRaf = 0;
			followSpring.reset();
		};
	});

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
				altitude?: number;
			}[] = body.positions ?? [];
			positions = raw
				.map((p) => ({
					ts: new Date(p.fixTime).getTime(),
					lat: p.latitude,
					lng: p.longitude,
					speed: p.speed ?? 0,
					course: p.course ?? 0,
					alt: p.altitude ?? 0
				}))
				.filter((p) => Number.isFinite(p.ts))
				.sort((a, b) => a.ts - b.ts);
			now = Date.now();
			if (fit) fitToTrack();
		} catch {
			failed = true;
		} finally {
			loading = false;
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
				course: Number(p.course) || 0,
				alt: Number(p.altitude) || 0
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
	function onMapReady(m: maplibregl.Map, container: HTMLDivElement): () => void {
		map = m;
		// User-driven pan/zoom/rotate yields the camera (follow off). Our own eased
		// recenters carry no originalEvent, so they never trip this.
		m.on('movestart', (e) => {
			if ((e as { originalEvent?: unknown }).originalEvent && followMode) followMode = false;
		});
		// Tag THIS page's map container so the control-offset CSS (in the style
		// block) can target its maplibre control corner without touching MapShell or
		// any other route, and so the on-map UI inherits the measured offset var.
		mapEl = container;
		container.classList.add('tripshare-map');
		applyCtrlOffset();
		m.on('load', () => {
			m.resize();
			void loadTrack(true).then(() => connectWs());
		});
		return () => {
			map = null;
			mapEl = null;
		};
	}

	// Offset the top-right map controls (and the on-map graph toggle) below the
	// full-width top bar. The bar height is dynamic (it wraps on narrow screens),
	// so measure it and publish the offset as a CSS var ON the map container —
	// inherited by both the controls and the on-map UI, and scoped to this page
	// since only this route sets the var + the `.tripshare-map` class.
	function applyCtrlOffset(): void {
		if (mapEl && topbarEl)
			mapEl.style.setProperty('--tripshare-ctrl-top', `${topbarEl.offsetHeight + 12}px`);
	}

	onMount(() => {
		const tick = setInterval(() => (now = Date.now()), 10_000);
		// Re-offset the controls whenever the top bar reflows (chips wrap on resize).
		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== 'undefined' && topbarEl) {
			ro = new ResizeObserver(() => applyCtrlOffset());
			ro.observe(topbarEl);
		}
		return () => {
			destroyed = true;
			clearInterval(tick);
			ro?.disconnect();
			stopPoll();
			if (wsRetry) clearTimeout(wsRetry);
			ws?.close();
			ws = null;
		};
	});

	// ── Timeline interaction ─────────────────────────────────────────────────────
	// Map a pointer x back to a time within the domain, then let `selectedIndex`
	// snap it to the nearest fix. Releasing at/near the far right returns to LIVE.
	function tsFromClientX(clientX: number): number {
		if (!timelineEl) return domainEnd;
		const rect = timelineEl.getBoundingClientRect();
		const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
		return domainStart + frac * Math.max(1, domainEnd - domainStart);
	}
	function timelinePointerDown(e: PointerEvent): void {
		if (positions.length === 0) return;
		dragging = true;
		timelineEl?.setPointerCapture?.(e.pointerId);
		scrubTs = tsFromClientX(e.clientX);
	}
	function timelinePointerMove(e: PointerEvent): void {
		if (dragging) scrubTs = tsFromClientX(e.clientX);
	}
	function timelinePointerUp(): void {
		if (!dragging) return;
		dragging = false;
		// Released at/near the far right → snap back to LIVE (follow new fixes).
		if (playheadFrac >= 0.985) scrubTs = null;
	}
	function timelineKey(e: KeyboardEvent): void {
		if (positions.length === 0) return;
		const last = positions.length - 1;
		let idx = selectedIndex < 0 ? last : selectedIndex;
		if (e.key === 'ArrowRight') idx = Math.min(last, idx + 1);
		else if (e.key === 'ArrowLeft') idx = Math.max(0, idx - 1);
		else if (e.key === 'End') idx = last;
		else if (e.key === 'Home') idx = 0;
		else return;
		e.preventDefault();
		scrubTs = idx >= last ? null : positions[idx].ts;
	}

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

		<!-- Centred load / empty / error state. Visible from page open (positions
		     empty + initial /track in flight), independent of the graph toggle. -->
		{#if positions.length === 0}
			<div class="loadstate" role="status" aria-live="polite">
				{#if loading}
					<span class="spinner" aria-hidden="true"></span>
					<span>lädt…</span>
				{:else if failed}
					<span class="lserr">Daten nicht verfügbar</span>
				{:else}
					<span>keine Positionen im Zeitraum</span>
				{/if}
			</div>
		{/if}

		<!-- Elevation + speed graph toggle (top-left; hidden while the panel is open).
		     Lives inside the map container so it inherits the measured offset var. -->
		{#if !showGraph}
			<button
				class="graphtoggle"
				class:active={showGraph}
				aria-pressed={showGraph}
				title="Höhen- & Tempo-Diagramm"
				onclick={() => (showGraph = !showGraph)}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<polyline
						points="3,17 9,11 13,14 21,5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
					<line
						x1="3"
						y1="21"
						x2="21"
						y2="21"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
					/>
				</svg>
			</button>
		{/if}

		<!-- Top strip: zoomable elevation + speed graph. Sits directly under the top
		     bar via the same measured --tripshare-ctrl-top offset; right-cleared of the
		     top-right map controls; never over the bottom-right gauges. -->
		{#if showGraph}
			<div class="graphpanel">
				<div class="graphhead">
					<span class="gtitle">Höhe &amp; Tempo</span>
					<span class="glegend">
						<span class="gk gk-alt">Höhe</span>
						<span class="gk gk-sp">Tempo</span>
					</span>
					{#if isGraphZoomed}
						<button class="greset" title="Zoom zurücksetzen" onclick={resetGraphZoom}
							>⤢ Reset</button
						>
					{/if}
					<button class="gclose" aria-label="Diagramm schließen" onclick={() => (showGraph = false)}
						>×</button
					>
				</div>
				{#if graphData}
					<div
						class="gplot"
						bind:this={gpEl}
						role="application"
						aria-label="Höhen- und Tempo-Diagramm – tippen zum Anspringen, scrollen oder ziehen zum Zoomen"
						title="Scrollen / Pinch: Zoom · Ziehen: Verschieben · Tippen: zur Position · Doppeltippen: Reset"
						onpointerdown={graphPointerDown}
						onpointermove={graphPointerMove}
						onpointerup={graphPointerUp}
						onpointercancel={graphPointerUp}
						onwheel={graphWheel}
					>
						<svg
							class="gsvg"
							viewBox={`0 0 ${graphData.W} ${graphData.H}`}
							preserveAspectRatio="none"
							role="img"
							aria-label="Höhe und Tempo über die Strecke"
						>
							<polyline
								class="gline-alt"
								points={graphData.altLine}
								vector-effect="non-scaling-stroke"
							/>
							<polyline
								class="gline-sp"
								points={graphData.spLine}
								vector-effect="non-scaling-stroke"
							/>
							{#if graphCursorX !== null}
								<line
									class="gcursor"
									x1={graphCursorX}
									x2={graphCursorX}
									y1="0"
									y2={graphData.H}
									vector-effect="non-scaling-stroke"
								/>
							{/if}
						</svg>
					</div>
					<div class="gaxis">
						<span
							>{graphData.useDist
								? `${graphData.dxLo.toFixed(1)} km`
								: `${Math.round(graphData.dxLo)}`}</span
						>
						<span class="gmid"
							>Höhe {Math.round(graphData.minAlt)}–{Math.round(graphData.maxAlt)} m · max {Math.round(
								graphData.maxSp
							)} km/h{isGraphZoomed ? ' · gezoomt' : ''}</span
						>
						<span
							>{graphData.useDist
								? `${graphData.dxHi.toFixed(1)} km`
								: `${Math.round(graphData.dxHi)}`}</span
						>
					</div>
				{:else}
					<div class="gempty">
						{loading ? 'lädt…' : failed ? 'Daten nicht verfügbar' : 'keine Positionen'}
					</div>
				{/if}
			</div>
		{/if}

		<!-- Bottom timeline: draggable playhead + a pulsing "live" point at the far
		     right. Container is click-through except the track/button (map stays
		     draggable); it sits below the bottom-right gauge with no overlap. -->
		{#if positions.length}
			<div class="timeline">
				<div
					class="tl-track"
					bind:this={timelineEl}
					role="slider"
					tabindex="0"
					aria-label="Zeitleiste – Position scrubben"
					aria-valuemin={domainStart}
					aria-valuemax={domainEnd}
					aria-valuenow={selectedPos ? selectedPos.ts : domainEnd}
					onpointerdown={timelinePointerDown}
					onpointermove={timelinePointerMove}
					onpointerup={timelinePointerUp}
					onpointercancel={timelinePointerUp}
					onkeydown={timelineKey}
				>
					<div class="tl-fill" style={`width:${(playheadFrac * 100).toFixed(2)}%`}></div>
					<div class="tl-live" class:on={isLive}></div>
					<div
						class="tl-head"
						class:scrub={isScrubbing}
						style={`left:${(playheadFrac * 100).toFixed(2)}%`}
					></div>
				</div>
				<div class="tl-labels">
					<span>{fmtStamp(domainStart)}</span>
					<span class="tl-now"
						>{isScrubbing && selectedPos
							? `${fmtStamp(selectedPos.ts)} · ${Math.round(selectedPos.speed)} km/h`
							: ''}</span
					>
					<button
						class="tl-livebtn"
						class:live={!isScrubbing}
						disabled={!isScrubbing && followMode}
						onclick={() => {
							scrubTs = null;
							followMode = true;
						}}>{isScrubbing ? 'zurück zu LIVE' : '● LIVE'}</button
					>
				</div>
			</div>
		{/if}
	{/snippet}

	<div
		class="topbar"
		bind:this={topbarEl}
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

	/* ── /tripshare-scoped: push the top-right map controls below the top bar ──────
	   `.tripshare-map` is added (in JS, onMapReady) ONLY to this page's map
	   container, and this component's CSS only loads on this route — so this rule
	   can never reach another page's controls. `--tripshare-ctrl-top` is the bar
	   height, measured + set on the container; `!important` beats MapShell's
	   ≤1023px `top: 56px` app-chrome offset (which does not apply to this
	   chromeless view). */
	:global(.tripshare-map .maplibregl-ctrl-top-right) {
		top: var(--tripshare-ctrl-top, 60px) !important;
	}

	/* Graph toggle — top-left, cleared below the bar via the same inherited var. */
	.graphtoggle {
		position: absolute;
		left: 12px;
		top: var(--tripshare-ctrl-top, 60px);
		z-index: 6;
		width: 34px;
		height: 34px;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: rgba(12, 14, 18, 0.78);
		color: rgba(255, 255, 255, 0.9);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		cursor: pointer;
	}
	.graphtoggle:hover {
		background: rgba(16, 19, 24, 0.9);
	}
	.graphtoggle.active {
		color: #34d15b;
		box-shadow: 0 0 0 1px rgba(52, 209, 91, 0.5);
	}
	.graphtoggle svg {
		width: 20px;
		height: 20px;
	}

	/* Graph panel — TOP strip, directly under the top bar via the same measured
	   offset var; right edge cleared of the top-right map controls (~50px). Never
	   over the bottom-right gauges (it's pinned to the top). */
	.graphpanel {
		position: absolute;
		left: 12px;
		right: 56px;
		top: var(--tripshare-ctrl-top, 60px);
		z-index: 7;
		max-width: 1100px;
		padding: 8px 10px 6px;
		box-sizing: border-box;
		border-radius: 10px;
		background: rgba(12, 14, 18, 0.86);
		box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		color: rgba(255, 255, 255, 0.92);
	}
	.graphhead {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 4px;
	}
	.gtitle {
		font:
			700 12px/1.2 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		letter-spacing: 0.02em;
	}
	.glegend {
		display: flex;
		gap: 10px;
		margin-left: auto;
	}
	.gk {
		font-size: 10px;
		display: flex;
		align-items: center;
		gap: 4px;
		color: rgba(255, 255, 255, 0.7);
	}
	.gk::before {
		content: '';
		width: 12px;
		height: 2px;
		border-radius: 2px;
	}
	.gk-alt::before {
		background: #ff9f0a;
	}
	.gk-sp::before {
		background: #35c5f0;
	}
	.gclose {
		border: none;
		background: transparent;
		color: rgba(255, 255, 255, 0.6);
		font-size: 18px;
		line-height: 1;
		padding: 0 2px;
		cursor: pointer;
	}
	.gclose:hover {
		color: #fff;
	}
	.greset {
		border: none;
		border-radius: 6px;
		padding: 2px 7px;
		font-size: 10px;
		font-weight: 700;
		background: rgba(255, 255, 255, 0.12);
		color: rgba(255, 255, 255, 0.85);
		cursor: pointer;
	}
	.greset:hover {
		background: rgba(255, 255, 255, 0.22);
	}
	/* Interaction surface: swallow touch gestures (pinch/pan) instead of scrolling
	   the page, and hint the tap-to-jump affordance. */
	.gplot {
		position: relative;
		touch-action: none;
		cursor: crosshair;
	}
	.gempty {
		height: 120px;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		color: rgba(255, 255, 255, 0.6);
	}
	.gsvg {
		display: block;
		width: 100%;
		height: 120px;
	}
	.gline-alt {
		fill: none;
		stroke: #ff9f0a;
		stroke-width: 1.6;
		stroke-linejoin: round;
	}
	.gline-sp {
		fill: none;
		stroke: #35c5f0;
		stroke-width: 1.6;
		stroke-linejoin: round;
	}
	.gcursor {
		stroke: rgba(255, 255, 255, 0.55);
		stroke-width: 1;
		stroke-dasharray: 3 3;
	}
	.gaxis {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin-top: 2px;
		font-size: 10px;
		color: rgba(255, 255, 255, 0.5);
		font-variant-numeric: tabular-nums;
	}
	.gaxis .gmid {
		color: rgba(255, 255, 255, 0.7);
		text-align: center;
	}

	/* Centred load / empty / error pill. Purely informational → click-through so the
	   map underneath stays draggable while it shows. */
	.loadstate {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 8;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 12px 18px;
		border-radius: 12px;
		background: rgba(12, 14, 18, 0.82);
		color: rgba(255, 255, 255, 0.92);
		font:
			600 14px/1.2 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		pointer-events: none;
	}
	.loadstate .lserr {
		color: #ff8a80;
	}
	.spinner {
		width: 18px;
		height: 18px;
		border-radius: 50%;
		border: 2.5px solid rgba(255, 255, 255, 0.25);
		border-top-color: #34d15b;
		animation: spin 0.8s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* Bottom timeline (pinned). Click-through except the track/button so the map
	   stays draggable; below the bottom-right gauge with no vertical overlap. */
	.timeline {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 6;
		padding: 8px 16px 10px;
		box-sizing: border-box;
		background: linear-gradient(to top, rgba(12, 14, 18, 0.82), rgba(12, 14, 18, 0));
		pointer-events: none;
	}
	.tl-track {
		position: relative;
		height: 10px;
		border-radius: 6px;
		background: rgba(255, 255, 255, 0.16);
		cursor: pointer;
		pointer-events: auto;
		touch-action: none;
	}
	.tl-fill {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		border-radius: 6px;
		background: rgba(10, 132, 255, 0.6);
		pointer-events: none;
	}
	.tl-head {
		position: absolute;
		top: 50%;
		width: 16px;
		height: 16px;
		margin-left: -8px;
		transform: translateY(-50%);
		border-radius: 50%;
		background: #fff;
		border: 2px solid rgba(10, 132, 255, 0.95);
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
		pointer-events: none;
	}
	.tl-head.scrub {
		border-color: #ff9f0a;
	}
	.tl-live {
		position: absolute;
		right: -2px;
		top: 50%;
		width: 10px;
		height: 10px;
		margin-top: -5px;
		border-radius: 50%;
		background: rgba(255, 255, 255, 0.4);
		pointer-events: none;
	}
	.tl-live.on {
		background: #34d15b;
		box-shadow: 0 0 0 0 rgba(52, 209, 91, 0.6);
		animation: pulse 1.8s ease-out infinite;
	}
	.tl-labels {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 5px;
		font-size: 11px;
		color: rgba(255, 255, 255, 0.6);
		font-variant-numeric: tabular-nums;
		pointer-events: none;
	}
	.tl-now {
		flex: 1 1 auto;
		text-align: center;
		color: #fff;
	}
	.tl-livebtn {
		pointer-events: auto;
		border: none;
		border-radius: 6px;
		padding: 2px 8px;
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.04em;
		background: rgba(255, 255, 255, 0.1);
		color: rgba(255, 255, 255, 0.85);
		cursor: pointer;
	}
	.tl-livebtn.live {
		color: #34d15b;
		background: rgba(52, 209, 91, 0.12);
	}
	.tl-livebtn:disabled {
		cursor: default;
	}
</style>
