<!--
  Naming a place where it is met: name, icon and radius, the radius as a circle on
  a small map; a tap on that map moves the place. A modal <dialog> the phone's back
  button closes, mounted once in the protected layout (placeSheet opens it).
-->
<script lang="ts">
	import { pushState } from '$app/navigation';
	import { untrack } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type maplibregl from 'maplibre-gl';
	import TellMe from '$lib/components/TellMe.svelte';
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

	let dialog: HTMLDialogElement | undefined = $state();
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
	/** Whether the history holds the entry this sheet pushed. */
	let entry = false;

	const open = $derived($placeSheet);
	const edited = $derived(open?.place ?? null);

	$effect(() => {
		const o = open;
		if (!dialog) return;
		if (!o) {
			if (dialog.open) dialog.close();
			return;
		}
		untrack(() => {
			name = o.place?.name ?? o.draft?.name ?? '';
			filled = false;
			icon = o.place?.icon ?? o.draft?.icon ?? 'place';
			radiusM = o.place?.radiusM ?? o.draft?.radiusM ?? RADIUS_DEFAULT_M;
			at = o.place ? { lat: o.place.lat, lon: o.place.lon } : { lat: o.lat, lon: o.lon };
			err = '';
			sure = false;
		});
		if (!dialog.open) {
			dialog.showModal();
			untrack(() => pushState('', {}));
			entry = true;
		}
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
			m.addSource('ps-circle', { type: 'geojson', data: circle(at.lat, at.lon, radiusM) });
			m.addSource('ps-centre', { type: 'geojson', data: centre() });
			m.addLayer({
				id: 'ps-fill',
				type: 'fill',
				source: 'ps-circle',
				// theme-lint: data colour (the place drawn on the base map)
				paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.18 }
			});
			m.addLayer({
				id: 'ps-line',
				type: 'line',
				source: 'ps-circle',
				// theme-lint: data colour (the place drawn on the base map)
				paint: { 'line-color': '#2563eb', 'line-width': 2 }
			});
			m.addLayer({
				id: 'ps-dot',
				type: 'circle',
				source: 'ps-centre',
				// theme-lint: data colour (the place drawn on the base map)
				paint: {
					'circle-color': '#2563eb',
					'circle-radius': 5,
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

	async function act(what: () => Promise<void>): Promise<void> {
		busy = true;
		err = '';
		try {
			await what();
			close();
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

	function close(): void {
		placeSheet.set(null);
		if (entry) {
			entry = false;
			history.back();
		}
	}

	/** The back button took the entry: close without going back a second time. */
	function onPopState(): void {
		if (!entry) return;
		entry = false;
		placeSheet.set(null);
	}
</script>

<svelte:window onpopstate={onPopState} />

<dialog
	bind:this={dialog}
	class="km-place"
	aria-labelledby="km-place-title"
	oncancel={(e) => {
		e.preventDefault();
		close();
	}}
	onclick={(e) => {
		if (e.target === dialog) close();
	}}
>
	{#if open}
		<form onsubmit={submit}>
			<header>
				<h4 id="km-place-title">{edited ? 'Edit place' : 'Name this place'}</h4>
				<button type="button" class="x" aria-label="Close" onclick={close}>
					<span class="material-icons">close</span>
				</button>
			</header>
			<!-- First: on a phone it is in reach without scrolling, and a place opened for
			     a message needs one tap. -->
			{#if edited}<TellMe placeId={edited.id} />{/if}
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
			<div class="km-bar" role="group" aria-label="Icon">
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
</dialog>

<style>
	.km-place {
		margin: auto auto 0;
		width: 100%;
		max-width: 420px;
		max-height: calc(100dvh - 24px);
		box-sizing: border-box;
		padding: 0;
		border: 1px solid var(--km-divider-soft);
		border-bottom: none;
		border-radius: 12px 12px 0 0;
		background: var(--km-surface-sunk);
		color: var(--km-text);
		box-shadow: 0 -6px 20px var(--km-shadow-45);
	}
	.km-place::backdrop {
		background: var(--km-backdrop);
	}
	@media (min-width: 700px) {
		.km-place {
			margin: auto;
			border-bottom: 1px solid var(--km-divider-soft);
			border-radius: 12px;
		}
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 8px 14px max(12px, env(safe-area-inset-bottom));
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	h4 {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.x {
		display: flex;
		padding: 6px;
		background: none;
		border: none;
		color: var(--km-text-5);
		cursor: pointer;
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
	.km-bar > button {
		flex: 1;
		min-height: 40px;
	}
	.radius {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 13px;
	}
	.radius input {
		flex: 1;
		accent-color: var(--km-primary);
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
	.actions {
		display: flex;
		gap: 8px;
	}
	.actions button {
		flex: 1;
		min-height: 44px;
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}
	.actions .go {
		background: var(--km-primary-strong);
		border-color: var(--km-primary-strong);
		color: var(--km-on-accent);
	}
	.actions .del {
		color: var(--km-danger);
	}
	.actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
