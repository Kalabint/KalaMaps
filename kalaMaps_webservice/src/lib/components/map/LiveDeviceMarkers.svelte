<!--
  Live device markers, as Traccar draws them (traccar-web map/core
  preloadImages.js): a white circle with the category's icon, tinted by the
  connection status, and the name above. DOM markers, so they sit over the
  deck.gl canvas and need no picking. A click follows the device; a click on
  the followed one stops following.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import {
		deviceCategories,
		followDevice,
		iconLayer_data,
		LiveData,
		type IconEntry
	} from '$lib/stores/shared';

	let { map }: { map: maplibregl.Map | null } = $props();

	/** Traccar's category -> icon (mapIcons, mapIconKey), as Material Icons ligatures. */
	const ICONS: Record<string, string> = {
		animal: 'pets',
		bicycle: 'directions_bike',
		boat: 'sailing',
		bus: 'directions_bus',
		trolleybus: 'directions_bus',
		car: 'directions_car',
		offroad: 'directions_car',
		pickup: 'directions_car',
		camper: 'rv_hookup',
		crane: 'precision_manufacturing',
		helicopter: 'flight',
		motorcycle: 'two_wheeler',
		person: 'person',
		plane: 'flight',
		scooter: 'moped',
		ship: 'directions_boat',
		tractor: 'agriculture',
		trailer: 'rv_hookup',
		train: 'train',
		tram: 'tram',
		truck: 'local_shipping',
		van: 'airport_shuttle'
	};
	const DEFAULT_ICON = 'location_on';

	/** Traccar's getStatusColor: success, error, neutral. */
	const STATUS: Record<string, string> = { online: '#2e7d32', offline: '#d32f2f' };
	const NEUTRAL = '#757575';

	interface Shown {
		marker: maplibregl.Marker;
		icon: HTMLSpanElement;
		name: HTMLSpanElement;
		root: HTMLDivElement;
	}
	const shown = new Map<number, Shown>();

	function create(e: IconEntry, m: maplibregl.Map): Shown {
		const root = document.createElement('div');
		root.className = 'ldm';
		const name = document.createElement('span');
		name.className = 'ldm-name';
		const dot = document.createElement('span');
		dot.className = 'ldm-dot';
		const icon = document.createElement('span');
		icon.className = 'material-icons ldm-icon';
		dot.append(icon);
		root.append(name, dot);
		// The map would read these as a pan or a routing click.
		for (const type of ['mousedown', 'touchstart', 'pointerdown', 'dblclick'])
			root.addEventListener(type, (ev) => ev.stopPropagation());
		root.addEventListener('click', (ev) => {
			ev.stopPropagation();
			followDevice.update((id) => (id === e.deviceId ? null : e.deviceId));
		});
		const marker = new maplibregl.Marker({ element: root, anchor: 'center' })
			.setLngLat(e.coordinates as [number, number])
			.addTo(m);
		return { marker, icon, name, root };
	}

	$effect(() => {
		const m = map;
		if (!m) return;
		const entries = $iconLayer_data;
		const status = $LiveData.devices;
		const categories = $deviceCategories;
		const followed = $followDevice;
		const seen = new Set<number>();
		for (const e of entries) {
			seen.add(e.deviceId);
			const s = shown.get(e.deviceId) ?? create(e, m);
			shown.set(e.deviceId, s);
			s.marker.setLngLat(e.coordinates as [number, number]);
			const label = e.name ?? String(e.deviceId);
			if (s.name.textContent !== label) s.name.textContent = label;
			const category = status?.[e.deviceId]?.category ?? categories[e.deviceId] ?? e.category;
			const glyph = ICONS[category ?? ''] ?? DEFAULT_ICON;
			if (s.icon.textContent !== glyph) s.icon.textContent = glyph;
			s.icon.style.color = STATUS[status?.[e.deviceId]?.status ?? ''] ?? NEUTRAL;
			s.root.classList.toggle('followed', followed === e.deviceId);
			s.root.title = followed === e.deviceId ? `${label}: stop following` : `${label}: follow`;
		}
		for (const [id, s] of shown) {
			if (seen.has(id)) continue;
			s.marker.remove();
			shown.delete(id);
		}
	});

	onDestroy(() => {
		for (const s of shown.values()) s.marker.remove();
		shown.clear();
	});
</script>

<style>
	/* No position here: maplibre's .maplibregl-marker is absolute, and the name
	   is placed against it. z-index: the map canvas is z-index 1 in this
	   container (deck-widget-container), which drew it over the markers. */
	:global(.ldm) {
		z-index: 2;
		cursor: pointer;
	}
	:global(.ldm-dot) {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		border-radius: 50%;
		background: #fff;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
	}
	:global(.ldm.followed .ldm-dot) {
		box-shadow:
			0 0 0 3px #3b82f6,
			0 1px 3px rgba(0, 0, 0, 0.45);
	}
	:global(.ldm-icon) {
		font-size: 18px;
	}
	:global(.ldm-name) {
		position: absolute;
		bottom: 100%;
		left: 50%;
		transform: translateX(-50%);
		margin-bottom: 2px;
		white-space: nowrap;
		font:
			600 11px system-ui,
			sans-serif;
		color: #fff;
		text-shadow:
			0 0 2px #000,
			0 0 2px #000,
			0 0 3px #000;
		pointer-events: none;
	}
</style>
