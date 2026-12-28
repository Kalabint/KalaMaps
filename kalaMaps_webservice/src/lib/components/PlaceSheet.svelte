<!--
  Naming a place where it is met: name, icon and radius, the radius as a circle on
  a small map; a tap on that map moves the place. Mounted once in the protected
  layout (placeSheet opens it).
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type maplibregl from 'maplibre-gl';
	import Sheet from './Sheet.svelte';
	import { cssColour, themeVersion } from '$lib/theme';
	import { createKalaMap } from '$lib/utils/mapInit';
	import { placeSheet, removePlace, savePlace } from '$lib/stores/places';
	import {
		NAME_MAX,
		PLACE_ICONS,
		PLACE_WORDS,
		RADIUS_DEFAULT_M,
		RADIUS_MAX_M,
		RADIUS_MIN_M,
		type PlaceIcon
	} from '$lib/utils/places';

	let sheet: ReturnType<typeof Sheet> | undefined = $state();
	let mapEl: HTMLDivElement | undefined = $state();
	let name = $state('');
	/** The name is a word an icon put there, which the next icon may replace. */
	let filled = false;
	let icon = $state<PlaceIcon>('place');
	let radiusM = $state(RADIUS_DEFAULT_M);
	let at = $state({ lat: 0, lon: 0 });
	let busy = $state(false);
	let err = $state('');
	/** Delete takes a second tap. */
	let sure = $state(false);

	const open = $derived($placeSheet);
	const edited = $derived(open?.place ?? null);

	$effect(() => {
		const o = open;
		if (!o) return;
		untrack(() => {
			name = o.place?.name ?? o.draft?.name ?? '';
			filled = false;
			icon = o.place?.icon ?? o.draft?.icon ?? 'place';
			radiusM = o.place?.radiusM ?? o.draft?.radiusM ?? RADIUS_DEFAULT_M;
			at = o.place ? { lat: o.place.lat, lon: o.place.lon } : { lat: o.lat, lon: o.lon };
			err = '';
			sure = false;
		});
	});

	/** The radius as a polygon: 64 points around the centre. */
	function circle(lat: number, lon: number, m: number): GeoJSON.Feature {
		const dLat = m / 111_195;
		const dLon = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
		const ring = Array.from({ length: 65 }, (_, i) => {
			const a = (i / 64) * 2 * Math.PI;
			return [lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)];
		});
		return {
			type: 'Feature',
			properties: {},
			geometry: { type: 'Polygon', coordinates: [ring] }
		};
	}
	const centre = (): GeoJSON.Feature => ({
		type: 'Feature',
		properties: {},
		geometry: { type: 'Point', coordinates: [at.lon, at.lat] }
	});

	let map: maplibregl.Map | null = null;
	let ready = $state(false);

	/** The whole circle in view, with room around it. */
	function frame(): void {
		if (!map) return;
		const ring = (circle(at.lat, at.lon, radiusM).geometry as GeoJSON.Polygon).coordinates[0];
		const lons = ring.map((p) => p[0]);
		const lats = ring.map((p) => p[1]);
		// eslint-disable-next-line no-restricted-syntax -- the sheet's own map, no followed camera
		map.fitBounds(
			[
				[Math.min(...lons), Math.min(...lats)],
				[Math.max(...lons), Math.max(...lats)]
			],
			{ padding: 24, duration: 0 }
		);
	}

	$effect(() => {
		const el = mapEl;
		if (!el) return;
		const m = createKalaMap(el, {
			...untrack(() => ({ longitude: at.lon, latitude: at.lat })),
			zoom: 14
		});
		if (!m) return;
		map = m;
		m.on('load', () => {
			const blue = cssColour('--km-accent');
			m.addSource('ps-circle', { type: 'geojson', data: circle(at.lat, at.lon, radiusM) });
			m.addSource('ps-centre', { type: 'geojson', data: centre() });
			m.addLayer({
				id: 'ps-fill',
				type: 'fill',
				source: 'ps-circle',
				paint: { 'fill-color': blue, 'fill-opacity': 0.18 }
			});
			m.addLayer({
				id: 'ps-line',
				type: 'line',
				source: 'ps-circle',
				paint: { 'line-color': blue, 'line-width': 2 }
			});
			m.addLayer({
				id: 'ps-dot',
				type: 'circle',
				source: 'ps-centre',
				paint: {
					'circle-color': blue,
					'circle-radius': 5,
					// theme-lint: data colour (white rim of the dot on the base map)
					'circle-stroke-color': '#fff',
					'circle-stroke-width': 2
				}
			});
			ready = true;
			m.resize();
			frame();
		});
		m.on('click', (e) => (at = { lat: e.lngLat.lat, lon: e.lngLat.wrap().lng }));
		return () => {
			ready = false;
			map = null;
			m.remove();
		};
	});

	$effect(() => {
		const data = circle(at.lat, at.lon, radiusM);
		const dot = centre();
		if (!ready || !map) return;
		(map.getSource('ps-circle') as maplibregl.GeoJSONSource).setData(data);
		(map.getSource('ps-centre') as maplibregl.GeoJSONSource).setData(dot);
	});

	$effect(() => {
		void $themeVersion;
		if (!ready || !map) return;
		const blue = cssColour('--km-accent');
		map.setPaintProperty('ps-fill', 'fill-color', blue);
		map.setPaintProperty('ps-line', 'line-color', blue);
		map.setPaintProperty('ps-dot', 'circle-color', blue);
	});

	async function act(what: () => Promise<void>): Promise<void> {
		busy = true;
		err = '';
		try {
			await what();
			sheet?.close();
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}

	/** A typed name is never touched. No focus moves, so no keyboard comes up. */
	function pick(key: PlaceIcon): void {
		icon = key;
		if (!filled && name.trim()) return;
		name = PLACE_WORDS[key];
		filled = name !== '';
		err = '';
	}

	function submit(e: SubmitEvent): void {
		e.preventDefault();
		if (!name.trim()) {
			err = 'Give the place a name.';
			return;
		}
		void act(() => savePlace(edited?.id ?? null, { name, icon, radiusM, ...at }));
	}
</script>

<Sheet
	bind:this={sheet}
	open={!!open}
	onclose={() => placeSheet.set(null)}
	class="km-place"
	labelledby="km-place-title"
>
	{#if open}
		<form onsubmit={submit}>
			<header>
				<h4 id="km-place-title">{edited ? 'Edit place' : 'Name this place'}</h4>
				<button type="button" class="x" aria-label="Close">
					<span class="material-icons">close</span>
				</button>
			</header>
			<input
				type="text"
				class="name"
				bind:value={name}
				oninput={() => (filled = false)}
				maxlength={NAME_MAX}
				placeholder="Name"
				aria-label="Name"
				autocomplete="off"
			/>
			<div class="seg" role="group" aria-label="Icon">
				{#each Object.entries(PLACE_ICONS) as [key, ligature] (key)}
					<button
						type="button"
						title={key}
						aria-label={key}
						aria-pressed={icon === key}
						onclick={() => pick(key as PlaceIcon)}
					>
						<span class="material-icons">{ligature}</span>
					</button>
				{/each}
			</div>
			<label class="radius">
				<span>Radius</span>
				<input
					type="range"
					min={RADIUS_MIN_M}
					max={RADIUS_MAX_M}
					step="10"
					bind:value={radiusM}
					onchange={frame}
				/>
				<output>{radiusM} m</output>
			</label>
			<div class="map" bind:this={mapEl}></div>
			<p class="hint">Tap the map to move the place.</p>
			{#if err}<p class="err" role="alert">{err}</p>{/if}
			<div class="actions">
				{#if edited}
					<button
						type="button"
						class="del"
						disabled={busy}
						onclick={() => (sure ? void act(() => removePlace(edited.id)) : (sure = true))}
						>{sure ? 'Really delete?' : 'Delete'}</button
					>
				{/if}
				<button type="submit" class="go" disabled={busy}>Save</button>
			</div>
		</form>
	{/if}
</Sheet>

<style>
	:global(dialog.km-sheet.km-place) {
		max-width: 420px;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 14px max(12px, env(safe-area-inset-bottom));
	}
	.name {
		box-sizing: border-box;
		width: 100%;
		min-height: 40px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
		font-size: 16px;
	}
	/* Every icon in one row, also on a phone: no side padding. */
	.seg > button {
		flex: 1;
		min-height: 40px;
		padding-inline: 0;
	}
	.radius {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 13px;
	}
	.radius input {
		flex: 1;
		accent-color: var(--km-accent);
	}
	output {
		min-width: 56px;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.map {
		height: 200px;
		flex: none;
		background: var(--km-surface-deep);
	}
	p {
		margin: -4px 0 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.err {
		color: var(--km-danger);
	}
	.actions .del {
		color: var(--km-danger);
	}
</style>
