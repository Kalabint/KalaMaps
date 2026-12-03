<!--
  Live device markers, as Traccar draws them (traccar-web map/core
  preloadImages.js): a white circle with the category's icon, tinted by the
  connection status, and the name above. DOM markers, so they sit over the
  deck.gl canvas and need no picking. A click follows the device; a click on
  the followed one stops following. Below GROUP_MAX_ZOOM, markers within
  GROUP_PX of each other show as one circle with their count (markerGroups.ts);
  a click on it zooms to them. The followed device is never grouped.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { groupPoints } from '$lib/utils/markerGroups';
	import {
		deviceCategories,
		followDevice,
		iconLayer_data,
		LiveData,
		type IconEntry
	} from '$lib/stores/shared';

	import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';

	let {
		map,
		viewport = null
	}: {
		map: maplibregl.Map | null;
		/** Moves the camera for a group's click (no raw map camera calls). */
		viewport?: ViewportManager | null;
	} = $props();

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

	const GROUP_PX = 40;
	const GROUP_MAX_ZOOM = 17;
	/** Group markers by their sorted member ids. */
	const groups = new Map<string, { marker: maplibregl.Marker; root: HTMLDivElement }>();
	let followedId: number | null = null;
	/** The followed device's position from the camera's follow loop; null: its newest fix. */
	let followPos: [number, number] | null = null;
	/** Each device's newest fix, to put the followed marker back when the follow ends. */
	const newest = new Map<number, [number, number]>();

	// The followed marker rides the camera's own target, frame by frame.
	$effect(() => {
		const v = viewport;
		if (!v) return;
		v.onFollowSample = (sample) => {
			const s = followedId === null ? undefined : shown.get(followedId);
			if (sample) {
				followPos = [sample.longitude, sample.latitude];
				s?.marker.setLngLat(followPos);
			} else if (followPos) {
				followPos = null;
				const fix = followedId === null ? undefined : newest.get(followedId);
				if (s && fix) s.marker.setLngLat(fix);
			}
		};
		return () => {
			v.onFollowSample = null;
			followPos = null;
		};
	});

	function groupMarker(key: string, m: maplibregl.Map) {
		const root = document.createElement('div');
		root.className = 'ldm ldm-group';
		const dot = document.createElement('span');
		dot.className = 'ldm-dot';
		root.append(dot);
		for (const type of ['mousedown', 'touchstart', 'pointerdown', 'dblclick'])
			root.addEventListener(type, (ev) => ev.stopPropagation());
		root.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const b = new maplibregl.LngLatBounds();
			for (const id of key.split(',')) {
				const s = shown.get(Number(id));
				if (s) b.extend(s.marker.getLngLat());
			}
			if (b.isEmpty()) return;
			const [sw, ne] = b.toArray() as [[number, number], [number, number]];
			viewport?.fitBounds([sw, ne], { padding: 80, maxZoom: GROUP_MAX_ZOOM });
		});
		const marker = new maplibregl.Marker({ element: root, anchor: 'center' })
			.setLngLat([0, 0])
			.addTo(m);
		return { marker, root };
	}

	/** Hide grouped device markers and place one marker per group of two or more. */
	function layout(m: maplibregl.Map): void {
		const points = [...shown].map(([id, s]) => ({ id, ...m.project(s.marker.getLngLat()) }));
		const sets =
			m.getZoom() >= GROUP_MAX_ZOOM
				? points.map((p) => [p.id])
				: groupPoints(points, GROUP_PX, new Set(followedId === null ? [] : [followedId]));
		const live = new Set<string>();
		for (const ids of sets) {
			for (const id of ids) {
				const s = shown.get(id);
				if (s) s.root.style.display = ids.length > 1 ? 'none' : '';
			}
			if (ids.length < 2) continue;
			const key = ids.join(',');
			live.add(key);
			const g = groups.get(key) ?? groupMarker(key, m);
			groups.set(key, g);
			let lng = 0;
			let lat = 0;
			for (const id of ids) {
				const p = shown.get(id)!.marker.getLngLat();
				lng += p.lng / ids.length;
				lat += p.lat / ids.length;
			}
			g.marker.setLngLat([lng, lat]);
			(g.root.firstChild as HTMLElement).textContent = String(ids.length);
			g.root.title = ids.map((id) => shown.get(id)!.name.textContent).join('\n');
		}
		for (const [key, g] of groups) {
			if (live.has(key)) continue;
			g.marker.remove();
			groups.delete(key);
		}
	}

	// Zoom, rotation and pitch change screen distances; a pan does not.
	$effect(() => {
		const m = map;
		if (!m) return;
		let frame = 0;
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(() => ((frame = 0), layout(m)));
		};
		m.on('zoom', schedule);
		m.on('rotate', schedule);
		m.on('pitch', schedule);
		return () => {
			cancelAnimationFrame(frame);
			m.off('zoom', schedule);
			m.off('rotate', schedule);
			m.off('pitch', schedule);
		};
	});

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
		followedId = followed;
		const seen = new Set<number>();
		for (const e of entries) {
			seen.add(e.deviceId);
			const s = shown.get(e.deviceId) ?? create(e, m);
			shown.set(e.deviceId, s);
			const fix = e.coordinates as [number, number];
			newest.set(e.deviceId, fix);
			s.marker.setLngLat(followed === e.deviceId && followPos ? followPos : fix);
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
			newest.delete(id);
		}
		layout(m);
	});

	onDestroy(() => {
		for (const s of shown.values()) s.marker.remove();
		for (const g of groups.values()) g.marker.remove();
		shown.clear();
		groups.clear();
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
	:global(.ldm-group .ldm-dot) {
		width: 34px;
		height: 34px;
		font:
			700 13px system-ui,
			sans-serif;
		color: #333;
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
