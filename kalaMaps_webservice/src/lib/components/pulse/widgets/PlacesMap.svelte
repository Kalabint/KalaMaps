<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'places-map',
		title: 'places',
		description:
			'Where the device has been and its new ground, and where trips start and end; tap a place for the drives from it.',
		needs: [],
		defaultOn: true,
		order: 130,
		wide: true
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import { onDestroy, tick } from 'svelte';
	import type maplibregl from 'maplibre-gl';
	import { cellToBoundary } from 'h3-js';
	import { turboHex } from '$lib/utils/colormap';
	import { loadOnVisible } from '$lib/utils/loadOnVisible';
	import { startReconnect } from '$lib/utils/reconnect';
	import { rangeLabel } from '../helpers';
	import { haversineM } from '$lib/utils/pulseRoutine';
	import { placesHeader, type PulsePlaces } from '$lib/utils/pulsePlaces';
	import type { PulseWidgetCtx } from '../types';
	import { nameSpot, places } from '$lib/stores/places';
	import { placeAt } from '$lib/utils/places';
	import { mountPlaceLabels, type PlaceLabels } from '$lib/utils/placeLabels';
	import { cssColour, mapDark, themeVersion } from '$lib/theme';
	import { parseDeviceRefKey } from '$lib/deviceRef';
	import { mountDarkening, type Darkening } from '$lib/utils/darkening';
	import { FOG_DEFAULTS, mountFog, type Fog } from '$lib/utils/fogLayer';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	// Above the sidebar and the bottom bar's account popup (both z-index 1000).
	const FULL_Z = 1100;
	/** New ground sits at Turbo's hot end, the one place the map uses that scale. */
	const NEW_FILL = turboHex(0.85);
	/** Destination rows shown; the rest fold into one line. */
	const TOP = 5;

	let data = $state<PulsePlaces | null>(null);
	let status = $state<'loading' | 'ok' | 'error'>('loading');
	/** The selected place by its coordinates, so it survives a refetch that reorders places. */
	let selKey = $state<string | null>(null);
	let full = $state(false);
	let mapEl = $state<HTMLDivElement>();
	let map: maplibregl.Map | null = null;
	let styleReady = $state(false);
	// The card sits far down the page: MapLibre and the basemap are fetched as it comes near.
	let near = $state(false);
	let labels = $state.raw<PlaceLabels | null>(null);
	$effect(() => labels?.set($places));
	// Where the device has ever been, as Fog of war on /map draws it.
	let fog = $state.raw<{ layer: Fog; tiles: typeof import('$lib/utils/trackPoints') } | null>(null);
	let darkening = $state.raw<Darkening | null>(null);
	$effect(() => darkening?.ground($mapDark));
	const deviceKey = $derived(ctx.device.key);
	$effect(() => {
		const ref = parseDeviceRefKey(deviceKey);
		if (!fog || !ref) return;
		const { trackPointsUrl, DENSITY_FACTOR } = fog.tiles;
		fog.layer.set(trackPointsUrl(location.origin, [ref], new Date(0), new Date(), DENSITY_FACTOR));
	});

	const keyOf = (p: { lon: number; lat: number }) => `${p.lon},${p.lat}`;
	const sel = $derived(
		data && selKey !== null ? data.places.findIndex((p) => keyOf(p) === selKey) : -1
	);
	const place = $derived(data && sel >= 0 ? data.places[sel] : null);
	const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

	// A string, so the fetch re-runs only when it changes: ctx itself is recreated by live
	// fixes and page re-renders.
	const url = $derived(
		`/api/pulse/places?${new URLSearchParams({
			device: ctx.device.key,
			tz: ctx.tz,
			days: String(ctx.range)
		})}`
	);

	$effect(() => {
		const u = url;
		const ac = new AbortController();
		status = 'loading';
		fetch(u, { signal: ac.signal })
			.then((r) => {
				if (!r.ok) throw new Error(String(r.status));
				return r.json() as Promise<PulsePlaces>;
			})
			.then((d) => {
				data = d;
				status = 'ok';
				const keep = d.places.find((p) => keyOf(p) === selKey);
				// The busiest place shows its detail without a tap.
				selKey = keep ? selKey : d.places.length ? keyOf(d.places[0]) : null;
				fit = true;
			})
			.catch((e) => {
				if (ac.signal.aborted || (e as Error).name === 'AbortError') return;
				data = null;
				status = 'error';
			});
		return () => ac.abort();
	});

	let fit = false;

	/** Page scroll must win over the small map; the full-screen map takes every gesture. */
	function setGestures(m: maplibregl.Map, all: boolean) {
		// scrollZoom would capture the page's wheel scroll; drag and pinch (touch) the
		// page's one-finger scroll. dragPan.disable()/touchZoomRotate.disable() drop
		// the maplibregl-touch-* canvas classes, which is what lifts `touch-action: none`.
		const touch = window.matchMedia('(pointer: coarse)').matches;
		if (all) {
			m.scrollZoom.enable();
			m.dragPan.enable();
			m.touchZoomRotate.enable();
		} else {
			m.scrollZoom.disable();
			if (touch) {
				m.dragPan.disable();
				m.touchZoomRotate.disable();
			}
		}
	}

	$effect(() => {
		const el = mapEl;
		if (!el || !near) return;
		let dead = false;
		let made: maplibregl.Map | null = null;
		const build = ([{ createKalaMap }, tiles]: [
			typeof import('$lib/utils/mapInit'),
			typeof import('$lib/utils/trackPoints')
		]) => {
			if (dead) return;
			const m = createKalaMap(el, { longitude: 8.2, latitude: 46.8, zoom: 6 });
			if (!m) return;
			map = made = m;
			// Already full screen if the module arrived after the tap.
			setGestures(m, full);
			m.on('load', () => {
				if (dead) return;
				// The veil lies under the base map's closing run of labels, so place names stay.
				const layers = m.getStyle().layers;
				const names = layers.findLastIndex((l) => l.type !== 'symbol') + 1;
				const dark = mountDarkening(m, layers[names]?.id);
				dark.set(FOG_DEFAULTS.veil);
				darkening = dark;
				fog = { layer: mountFog(m, FOG_DEFAULTS, dark), tiles };
				const blue = cssColour('--km-accent');
				m.addSource('pm-new', { type: 'geojson', data: empty() });
				m.addSource('pm-links', { type: 'geojson', data: empty() });
				m.addSource('pm-places', { type: 'geojson', data: empty() });
				m.addLayer({
					id: 'pm-new',
					type: 'fill',
					source: 'pm-new',
					paint: { 'fill-color': NEW_FILL, 'fill-opacity': 1 }
				});
				m.addLayer({
					id: 'pm-links',
					type: 'line',
					source: 'pm-links',
					paint: { 'line-color': blue, 'line-width': ['get', 'w'] }
				});
				m.addLayer({
					id: 'pm-places',
					type: 'circle',
					source: 'pm-places',
					// theme-lint: data colour (the ring of the selected place)
					paint: {
						'circle-color': blue,
						'circle-radius': ['min', 14, ['+', 3, ['*', 1.5, ['sqrt', ['get', 'ends']]]]],
						'circle-stroke-color': '#fff',
						'circle-stroke-width': ['case', ['get', 'sel'], 2, 0]
					}
				});
				m.on('click', 'pm-places', (e) => {
					const i = e.features?.[0]?.properties?.i;
					if (typeof i === 'number' && data) selKey = keyOf(data.places[i]);
				});
				m.on('mouseenter', 'pm-places', () => (m.getCanvas().style.cursor = 'pointer'));
				m.on('mouseleave', 'pm-places', () => (m.getCanvas().style.cursor = ''));
				labels = mountPlaceLabels(m);
				styleReady = true;
			});
		};
		void Promise.all([import('$lib/utils/mapInit'), import('$lib/utils/trackPoints')]).then(
			build,
			() => startReconnect(location.href)
		);
		return () => {
			dead = true;
			styleReady = false;
			labels?.destroy();
			labels = null;
			fog?.layer.destroy();
			fog = null;
			darkening?.destroy();
			darkening = null;
			made?.remove();
			map = null;
		};
	});

	const empty = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

	$effect(() => {
		void $themeVersion;
		if (!styleReady || !map) return;
		const blue = cssColour('--km-accent');
		map.setPaintProperty('pm-links', 'line-color', blue);
		map.setPaintProperty('pm-places', 'circle-color', blue);
	});

	// New ground and places follow the data; the camera only moves on a new load.
	$effect(() => {
		// styleReady first: the map is not state, so this order keeps the effect subscribed.
		if (!styleReady || !map) return;
		const d = data;
		(map.getSource('pm-new') as maplibregl.GeoJSONSource).setData({
			type: 'FeatureCollection',
			features: (d?.newCells ?? []).map((id) => ({
				type: 'Feature',
				properties: {},
				geometry: { type: 'Polygon', coordinates: [cellToBoundary(id, true)] }
			}))
		});
		(map.getSource('pm-places') as maplibregl.GeoJSONSource).setData({
			type: 'FeatureCollection',
			features: (d?.places ?? []).map((p, i) => ({
				type: 'Feature',
				properties: { i, ends: p.ends, sel: i === sel },
				geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
			}))
		});
		const lines: GeoJSON.Feature[] = [];
		if (d && place) {
			const peak = Math.max(...place.to.map(([, n]) => n), 1);
			for (const [j, n] of place.to) {
				if (j === sel) continue;
				lines.push({
					type: 'Feature',
					properties: { w: 1 + (4 * n) / peak },
					geometry: {
						type: 'LineString',
						coordinates: [
							[place.lon, place.lat],
							[d.places[j].lon, d.places[j].lat]
						]
					}
				});
			}
		}
		(map.getSource('pm-links') as maplibregl.GeoJSONSource).setData({
			type: 'FeatureCollection',
			features: lines
		});
		if (fit && d && place) {
			fit = false;
			// The selected place and its most frequent other destination: more places
			// widen the view to a country and hide the 300 m places and the new ground.
			// Lines to the rest run off the edge and show their direction.
			const top = place.to.find(([j]) => j !== sel);
			const pts: [number, number][] = [[place.lon, place.lat]];
			if (top) pts.push([d.places[top[0]].lon, d.places[top[0]].lat]);
			if (pts.length === 1) {
				// eslint-disable-next-line no-restricted-syntax -- standalone card map, no ViewportManager or followed camera
				map.jumpTo({ center: pts[0], zoom: 13 });
			} else {
				const lons = pts.map((q) => q[0]);
				const lats = pts.map((q) => q[1]);
				// eslint-disable-next-line no-restricted-syntax -- standalone card map, no ViewportManager or followed camera
				map.fitBounds(
					[
						[Math.min(...lons), Math.min(...lats)],
						[Math.max(...lons), Math.max(...lats)]
					],
					{ padding: 30, maxZoom: 14, duration: 0 }
				);
			}
		} else if (fit && d?.newCells.length) {
			// No known place yet: the new ground is what there is to look at.
			fit = false;
			fitNew();
		}
	});

	// The same map element changes layout; maplibre needs to be told its size.
	$effect(() => {
		const f = full;
		if (!map) return;
		setGestures(map, f);
		tick().then(() => map?.resize());
	});

	$effect(() => {
		if (!full) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			e.preventDefault();
			full = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	onDestroy(() => {
		full = false;
	});

	const km = (j: number) =>
		place && data
			? haversineM(place.lat, place.lon, data.places[j].lat, data.places[j].lon) / 1000
			: null;
	const header = $derived(data ? placesHeader(data.newCells, data.totalEver) : '');
	// The header's parts, so the new-ground one can be a button.
	const headerParts = $derived(header ? header.split(' · ') : []);

	/** New ground is usually outside the default frame (place plus top destination). */
	function fitNew() {
		if (!map || !data?.newCells.length) return;
		selKey = null;
		let w = 180,
			s = 90,
			e = -180,
			n = -90;
		for (const id of data.newCells) {
			for (const [lon, lat] of cellToBoundary(id, true)) {
				w = Math.min(w, lon);
				e = Math.max(e, lon);
				s = Math.min(s, lat);
				n = Math.max(n, lat);
			}
		}
		// eslint-disable-next-line no-restricted-syntax -- standalone card map, no ViewportManager or followed camera
		map.fitBounds(
			[
				[w, s],
				[e, n]
			],
			{ padding: 30, maxZoom: 15, duration: 0 }
		);
	}
	/** The viewer's name for a place found here, else its rank. */
	const label = (i: number) => {
		const p = data?.places[i];
		return (p && placeAt($places, p.lat, p.lon)?.name) ?? `place ${i + 1}`;
	};

	// Hour strip: W over B, scaled to the busiest hour.
	const peak = $derived(place ? Math.max(1, ...place.w.map((v, h) => v + place.b[h])) : 1);
	const total = $derived(place ? sum(place.w) + sum(place.b) : 0);
</script>

<section class="card pm" class:full style:--pm-z={FULL_Z} aria-label="Places map">
	<div class="card-head">
		<h3>places</h3>
		<span class="head-r">
			<span class="muted">{rangeLabel(ctx.range)}</span>
			<button type="button" class="txt" onclick={() => (full = !full)}>
				{full ? 'Close' : 'Full screen'}
			</button>
		</span>
	</div>
	{#if status === 'loading' && !data}
		<p class="hint">Loading places.</p>
	{:else if status === 'error'}
		<p class="hint">Places could not be loaded.</p>
	{:else if status === 'ok' && data && data.places.length === 0}
		<p class="hint">No known places yet: a place needs two trip starts or ends.</p>
	{/if}
	{#if data}
		<div class="hdr">
			{#each headerParts as part, i (i)}
				{#if i > 0}<span>&nbsp;·&nbsp;</span>{/if}
				{#if data.newCells.length && part.endsWith('new ground')}
					<button type="button" class="link" onclick={fitNew}>{part}</button>
				{:else}{part}{/if}
			{/each}
		</div>
		<div class="chart-key">
			{#if data.newCells.length}<span><i style:background={NEW_FILL}></i>new ground</span>{/if}
		</div>
	{/if}
	<div
		class="map"
		bind:this={mapEl}
		use:loadOnVisible={{
			load: () => (near = true),
			// Not before the data: until then the page is short and the card looks near.
			allowed: !near && status !== 'loading',
			ahead: 1
		}}
	></div>
	{#if place && data}
		<div class="detail">
			<div class="kv two">
				<span>{label(sel)}</span><b>{total} drives from here</b>
			</div>
			<button type="button" class="txt name-it" onclick={() => void nameSpot(place.lat, place.lon)}>
				{placeAt($places, place.lat, place.lon) ? 'Edit place' : 'Name this place'}
			</button>
			<svg
				class="strip"
				viewBox="0 0 240 56"
				preserveAspectRatio="none"
				role="img"
				aria-label="Departures per hour of day"
			>
				{#each place.w as w, h (h)}
					{@const b = place.b[h]}
					<rect
						x={h * 10 + 1}
						y={56 - (b / peak) * 56}
						width="8"
						height={(b / peak) * 56}
						fill="var(--km-accent)"
						fill-opacity="0.35"><title>{h}:00, usual {b}</title></rect
					>
					<rect
						x={h * 10 + 1}
						y={56 - ((b + w) / peak) * 56}
						width="8"
						height={(w / peak) * 56}
						fill="var(--km-accent)"><title>{h}:00, range {w}</title></rect
					>
				{/each}
				<rect x="0" y="55" width="240" height="1" fill="var(--km-surface-strong)" />
			</svg>
			<div class="ticks">
				{#each [0, 6, 12, 18] as h (h)}<span style:left="{(h / 24) * 100}%">{h}</span>{/each}
			</div>
			<div class="legend">
				<span><i class="sw solid"></i> range {sum(place.w)}</span>
				<span><i class="sw faint"></i> 56 days before {sum(place.b)}</span>
			</div>
			<div class="list">
				{#each place.to.slice(0, TOP) as [j, n] (j)}
					{@const d = km(j)}
					<button
						type="button"
						class="row"
						onclick={() => {
							selKey = keyOf(data!.places[j]);
							fit = true;
						}}
					>
						<span>to {label(j)}</span>
						<b>{n}</b>
						<span class="dist">{d !== null && j !== sel ? `${d.toFixed(1)} km` : 'same place'}</span
						>
					</button>
				{/each}
				{#if place.to.length > TOP}
					<div class="muted">
						other places: {sum(place.to.slice(TOP).map(([, n]) => n))} drives
					</div>
				{/if}
				{#if place.elsewhere > 0}
					<div class="row static"><span>elsewhere</span><b>{place.elsewhere}</b></div>
				{/if}
			</div>
		</div>
	{/if}
</section>

<style>
	.head-r {
		display: flex;
		align-items: baseline;
		gap: 10px;
	}
	.txt {
		padding: 0;
		background: none;
		border: 0;
		border-radius: 0;
		color: var(--km-accent);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
	.name-it {
		min-height: 28px;
	}
	.link {
		padding: 0;
		background: none;
		border: 0;
		border-radius: 0;
		color: var(--km-accent);
		font: inherit;
		cursor: pointer;
	}
	.link:hover {
		text-decoration: underline;
	}
	.hdr {
		color: var(--km-text-muted);
		font-size: 12px;
		line-height: 1.4;
	}
	.map {
		height: 260px;
		margin-top: 8px;
		background: var(--km-surface-deep);
	}
	.detail {
		margin-top: 8px;
	}
	.strip {
		display: block;
		width: 100%;
		height: 56px;
		margin-top: 8px;
	}
	.ticks {
		position: relative;
		height: 13px;
		color: var(--km-text-muted);
		font-size: 10px;
		line-height: 13px;
	}
	.ticks span {
		position: absolute;
		top: 0;
	}
	.legend {
		display: flex;
		gap: 12px;
		margin: 4px 0 8px;
		color: var(--km-text-muted);
		font-size: 11px;
	}
	.sw {
		display: inline-block;
		width: 8px;
		height: 8px;
		background: var(--km-accent);
	}
	.sw.faint {
		opacity: 0.35;
	}
	.row b {
		margin-left: auto;
		font-variant-numeric: tabular-nums;
	}
	.row .dist {
		min-width: 64px;
		color: var(--km-text-muted);
		text-align: right;
	}
	.row.static {
		cursor: default;
	}
	.row.static:hover {
		border-color: var(--km-line-soft);
	}

	/* The same elements, laid over the viewport: no second map, no reparenting. */
	.card.full {
		position: fixed;
		inset: 0;
		z-index: var(--pm-z);
		display: flex;
		flex-direction: column;
		padding: 12px 14px;
		border: 0;
		border-radius: 0;
		background: var(--km-surface-sunk);
	}
	.card.full .map {
		flex: 1;
		min-height: 0;
		height: auto;
	}
	.card.full .detail {
		max-height: 45%;
		overflow-y: auto;
	}
</style>
