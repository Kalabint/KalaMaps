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
	import {
		cardPlaces,
		placesHeader,
		type CardPlace,
		type PulseNewGround
	} from '$lib/utils/pulsePlaces';
	import { localHourFn, routineWindows } from '$lib/utils/pulseWindow';
	import {
		findPlaces,
		homeAndWork,
		stayOfRow,
		type FoundPlace,
		type PlaceStay,
		type StayRow,
		lastYear
	} from '$lib/shared/foundPlaces';
	import { placeNaming } from '$lib/utils/placeNaming';
	import type { PulseWidgetCtx } from '../types';
	import { loadDismissed, placeSheet, places } from '$lib/stores/places';
	import { placeAt, type DismissedPlace } from '$lib/utils/places';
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

	type Status = 'loading' | 'ok' | 'error';

	let ground = $state.raw<PulseNewGround | null>(null);
	let groundStatus = $state<Status>('loading');
	/** What the places are found in: one device's stays and the dismissed circles. */
	let read = $state.raw<{
		device: string;
		stays: PlaceStay[];
		dismissed: DismissedPlace[];
	} | null>(null);
	let readStatus = $state<Status>('loading');
	const status = $derived<Status>(
		groundStatus === 'error' || readStatus === 'error'
			? 'error'
			: groundStatus === 'ok' && readStatus === 'ok'
				? 'ok'
				: 'loading'
	);
	/** The tapped place, by key and position: naming a spot changes its key. 'none': no place. */
	let picked = $state.raw<{ key: string; lat: number; lon: number } | 'none' | null>(null);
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

	const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

	// Strings and numbers, so that nothing re-runs on a mere new ctx: live fixes and page
	// re-renders recreate it.
	const tz = $derived(ctx.tz);
	const range = $derived(ctx.range);
	const deviceName = $derived(ctx.device.name);

	// The rule of the places page (shared/foundPlaces), over this device's stays.
	const found = $derived(read ? findPlaces(read.stays, $places, read.dismissed) : []);
	const words = $derived(homeAndWork(found, new Map([[read?.device ?? '', deviceName]])));
	/** Those with a circle, most drives from them first. */
	const cards = $derived.by(() => {
		if (!read) return [];
		const { bounds, baselineStart } = routineWindows(tz, range, new Date());
		return cardPlaces(
			found,
			[bounds.from.getTime(), bounds.to.getTime()],
			[baselineStart.getTime(), bounds.from.getTime()],
			localHourFn(tz)
		);
	});
	const sel = $derived.by(() => {
		if (picked === 'none' || !cards.length) return -1;
		if (picked) {
			const { key, lat, lon } = picked;
			const held =
				cards.find((c) => c.p.key === key)?.p ??
				placeAt(
					cards.map((c) => c.p),
					lat,
					lon
				);
			if (held) return cards.findIndex((c) => c.p === held);
		}
		return 0;
	});
	const place = $derived<CardPlace | null>(cards[sel] ?? null);
	const pick = ({ key, lat, lon }: FoundPlace) => (picked = { key, lat, lon });

	const naming = placeNaming(() => words);
	// Tiles are asked only for what the card shows.
	$effect(() => {
		if (!near || !place) return;
		void naming.ask(place.p);
		for (const [j] of place.to.slice(0, TOP)) void naming.ask(cards[j].p);
	});

	/** A new load frames the map again, also after the new ground was tapped. */
	function loaded() {
		if (picked === 'none') picked = null;
		fit = true;
	}

	const url = $derived(
		`/api/pulse/places?${new URLSearchParams({ device: deviceKey, tz, days: String(range) })}`
	);

	$effect(() => {
		const u = url;
		const ac = new AbortController();
		groundStatus = 'loading';
		fetch(u, { signal: ac.signal })
			.then((r) => {
				if (!r.ok) throw new Error(String(r.status));
				return r.json() as Promise<PulseNewGround>;
			})
			.then((d) => {
				ground = d;
				groundStatus = 'ok';
				loaded();
			})
			.catch((e) => {
				if (ac.signal.aborted || (e as Error).name === 'AbortError') return;
				ground = null;
				groundStatus = 'error';
			});
		return () => ac.abort();
	});

	// The last year, the places page's default, so that both find the same spots. Pulse's
	// range does not change them.
	$effect(() => {
		const device = deviceKey;
		const ac = new AbortController();
		readStatus = 'loading';
		const [from, to] = lastYear(new Date());
		const q = new URLSearchParams({ device, from: from.toISOString(), to: to.toISOString() });
		const stays = fetch(`/api/places/stays?${q}`, { signal: ac.signal }).then((r) => {
			if (!r.ok) throw new Error(String(r.status));
			return r.json() as Promise<{ stays: StayRow[] }>;
		});
		Promise.all([stays, loadDismissed()])
			.then(([body, dismissed]) => {
				if (ac.signal.aborted) return;
				read = { device, stays: body.stays.map((r) => stayOfRow(device, r)), dismissed };
				readStatus = 'ok';
				loaded();
			})
			.catch(() => {
				if (ac.signal.aborted) return;
				read = null;
				readStatus = 'error';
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
					if (typeof i === 'number' && cards[i]) pick(cards[i].p);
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
		const d = ground;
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
			features: cards.map((c, i) => ({
				type: 'Feature',
				properties: { i, ends: c.ends, sel: i === sel },
				geometry: { type: 'Point', coordinates: [c.p.lon, c.p.lat] }
			}))
		});
		const lines: GeoJSON.Feature[] = [];
		if (place) {
			const peak = Math.max(...place.to.map(([, n]) => n), 1);
			for (const [j, n] of place.to) {
				if (j === sel) continue;
				lines.push({
					type: 'Feature',
					properties: { w: 1 + (4 * n) / peak },
					geometry: {
						type: 'LineString',
						coordinates: [
							[place.p.lon, place.p.lat],
							[cards[j].p.lon, cards[j].p.lat]
						]
					}
				});
			}
		}
		(map.getSource('pm-links') as maplibregl.GeoJSONSource).setData({
			type: 'FeatureCollection',
			features: lines
		});
		if (!fit || status !== 'ok') return;
		if (place) {
			fit = false;
			// The selected place and its most frequent other destination: more places
			// widen the view to a country and hide the small places and the new ground.
			// Lines to the rest run off the edge and show their direction.
			const top = place.to.find(([j]) => j !== sel);
			const pts: [number, number][] = [[place.p.lon, place.p.lat]];
			if (top) pts.push([cards[top[0]].p.lon, cards[top[0]].p.lat]);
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
		} else if (d?.newCells.length) {
			// No place yet: the new ground is what there is to look at.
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
		place ? haversineM(place.p.lat, place.p.lon, cards[j].p.lat, cards[j].p.lon) / 1000 : null;
	const header = $derived(ground ? placesHeader(ground.newCells, ground.totalEver) : '');
	// The header's parts, so the new-ground one can be a button.
	const headerParts = $derived(header ? header.split(' · ') : []);

	/** New ground is usually outside the default frame (place plus top destination). */
	function fitNew() {
		if (!map || !ground?.newCells.length) return;
		picked = 'none';
		let w = 180,
			s = 90,
			e = -180,
			n = -90;
		for (const id of ground.newCells) {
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
	// Hour strip: W over B, scaled to the busiest hour.
	const peak = $derived(place ? Math.max(1, ...place.w.map((v, h) => v + place.b[h])) : 1);
	// The destinations past TOP, those without a circle, dismissed and unknown ones.
	const others = $derived(place ? place.other + sum(place.to.slice(TOP).map(([, n]) => n)) : 0);
</script>

<!-- The user's name, else the places page's suggestion, in italics as there. -->
{#snippet name(p: FoundPlace)}
	{@const guess = p.place ? undefined : naming.suggestion(p)}
	{#if p.place}{p.place.name}{:else if guess}<i class="guess">{guess.name}</i>{:else}<span
			class="muted">No name yet</span
		>{/if}
{/snippet}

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
	{#if status === 'loading' && !read}
		<p class="hint">Loading places.</p>
	{:else if status === 'error'}
		<p class="hint">Places could not be loaded.</p>
	{:else if status === 'ok' && !cards.length}
		<p class="hint">
			{read?.stays.length
				? 'No drives in this range or the 56 days before.'
				: 'No places yet. They appear once the device has stayed somewhere.'}
		</p>
	{/if}
	{#if ground}
		<div class="hdr">
			{#each headerParts as part, i (i)}
				{#if i > 0}<span>&nbsp;·&nbsp;</span>{/if}
				{#if ground.newCells.length && part.endsWith('new ground')}
					<button type="button" class="link" onclick={fitNew}>{part}</button>
				{:else}{part}{/if}
			{/each}
		</div>
		<div class="chart-key">
			{#if ground.newCells.length}<span><i style:background={NEW_FILL}></i>new ground</span>{/if}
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
	{#if place}
		<div class="detail">
			<div class="kv two">
				<span>{@render name(place.p)}</span><b>{place.from} drives from here</b>
			</div>
			<button
				type="button"
				class="txt name-it"
				onclick={() => {
					// Held by position, so that the named place stays the selected one.
					pick(place.p);
					placeSheet.set(naming.sheetFor(place.p));
				}}
			>
				{place.p.place ? 'Edit place' : 'Name this place'}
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
							fit = true;
							pick(cards[j].p);
						}}
					>
						<span>to {@render name(cards[j].p)}</span>
						<b>{n}</b>
						<span class="dist">{d !== null && j !== sel ? `${d.toFixed(1)} km` : 'same place'}</span
						>
					</button>
				{/each}
				{#if others > 0}
					<div class="row static"><span>other places</span><b>{others}</b></div>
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
	.guess {
		font-style: italic;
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
