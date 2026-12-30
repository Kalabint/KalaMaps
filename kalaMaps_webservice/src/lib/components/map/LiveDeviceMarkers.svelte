<!--
  Live device markers, as Traccar draws them (traccar-web map/core
  preloadImages.js): a white circle with the category's icon, tinted by the
  connection status, and the name above. DOM markers, so they sit over the
  deck.gl canvas and need no picking. A click follows the device; a click on
  the followed one stops following. Below GROUP_MAX_ZOOM, markers within
  GROUP_PX of each other show as one circle with their count (markerGroups.ts);
  a click on it zooms to them. The followed device is never grouped.
  MapLibre writes the place of every marker on the map in every frame that moves
  it, so only what can be seen is on the map: no grouped device, nothing outside
  the view. Texts and colours are written only when they change.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { selectDevice } from '$lib/stores/cardDismissed';
	import maplibregl from 'maplibre-gl';
	import { groupPoints } from '$lib/utils/markerGroups';
	import { deviceRefKey } from '$lib/deviceRef';
	import {
		deviceCategories,
		followDevice,
		followPoint,
		iconLayer_data,
		LiveData,
		type IconEntry
	} from '$lib/stores/shared';
	import { haversineM } from '$lib/utils/flybyCorridor';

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
	// theme-lint: data colour (device status on a map marker)
	const STATUS: Record<string, string> = { online: '#2e7d32', offline: '#d32f2f' };
	// theme-lint: data colour (device status on a map marker)
	const NEUTRAL = '#757575';

	interface Placed {
		marker: maplibregl.Marker;
		root: HTMLDivElement;
	}
	interface Shown extends Placed {
		icon: HTMLSpanElement;
		name: HTMLSpanElement;
		/** The newest fix. The marker's own place is moved to the world copy in view. */
		at: [number, number];
		/** Where the marker is: the follow's point, or on the way from it to `at`. */
		away: [number, number] | null;
		color: string;
	}
	/** Every device, by deviceRefKey: a device id alone is unique only within one server. */
	const shown = new Map<string, Shown>();
	/**
	 * What is on the map: devices by their key, groups by their sorted member
	 * keys (comma-joined; a key has no comma).
	 */
	const placed = new Map<string, Placed>();

	const GROUP_PX = 40;
	const GROUP_MAX_ZOOM = 17;
	/** Around the view, for the names, which are wider than the circles. */
	const MARGIN_PX = 150;
	let followedId: string | null = null;

	/** A mouse that moved this far dragged the map (MapLibre's clickTolerance). */
	const CLICK_TOLERANCE_PX = 3;
	/**
	 * Markers with a finger on them. They stay on the map: a touch is sent to the
	 * node it started on, so taking that node off ends the map's pan or pinch.
	 */
	const touched = new Set<HTMLElement>();

	/**
	 * A press goes through to the map, so a drag pans and a pinch zooms. A tap is
	 * the marker's alone: no map click (a route pick) and no double-tap zoom.
	 */
	function onTap(root: HTMLElement, tap: () => void): void {
		let down: MouseEvent | null = null;
		root.addEventListener('mousedown', (ev) => (down = ev));
		root.addEventListener('click', (ev) => {
			ev.stopPropagation();
			// A mouse drag takes the marker along and so ends in a click on it.
			if (
				down &&
				Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) >= CLICK_TOLERANCE_PX
			)
				return;
			tap();
		});
		root.addEventListener('dblclick', (ev) => ev.stopPropagation());
		// MapLibre's double tap is made of touches, which the map has to see to pan.
		root.addEventListener(
			'touchstart',
			() => {
				touched.add(root);
				map?.doubleClickZoom.disable();
			},
			{ passive: true }
		);
		const lift = (ev: TouchEvent) => {
			if (ev.targetTouches.length) return;
			touched.delete(root);
			// After the map's own handling of this event.
			setTimeout(() => {
				if (touched.size || !map) return;
				map.doubleClickZoom.enable();
				layout(map);
			});
		};
		root.addEventListener('touchend', lift);
		root.addEventListener('touchcancel', lift);
	}

	function groupMarker(key: string): Placed {
		const root = document.createElement('div');
		root.className = 'ldm ldm-group';
		const dot = document.createElement('span');
		dot.className = 'ldm-dot';
		root.append(dot);
		onTap(root, () => {
			const b = new maplibregl.LngLatBounds();
			for (const id of key.split(',')) {
				const s = shown.get(id);
				if (s) b.extend(s.at);
			}
			if (b.isEmpty()) return;
			const [sw, ne] = b.toArray() as [[number, number], [number, number]];
			viewport?.fitBounds([sw, ne], { padding: 80, maxZoom: GROUP_MAX_ZOOM });
		});
		return { marker: new maplibregl.Marker({ element: root, anchor: 'center' }), root };
	}

	/** Put the devices and groups in view on the map and take everything else off it. */
	function layout(m: maplibregl.Map): void {
		const centre = m.getCenter().lng;
		const points = [...shown].map(([id, s]) => {
			const at = s.away ?? s.at;
			// The world copy next to the centre, as MapLibre does for a marker on the map.
			const lng = at[0] + 360 * Math.round((centre - at[0]) / 360);
			const { x, y } = m.project([lng, at[1]]);
			return { id, lng, lat: at[1], x, y };
		});
		const byId = new Map(points.map((p) => [p.id, p]));
		const sets =
			m.getZoom() >= GROUP_MAX_ZOOM
				? points.map((p) => [p.id])
				: groupPoints(points, GROUP_PX, new Set(followedId === null ? [] : [followedId]));
		const { width, height } = m.transform;
		const want = new Map<string, Placed>();
		for (const ids of sets) {
			// A group's members are within GROUP_PX of its first.
			const { x, y } = byId.get(ids[0])!;
			if (x < -MARGIN_PX || y < -MARGIN_PX || x > width + MARGIN_PX || y > height + MARGIN_PX)
				continue;
			if (ids.length === 1) {
				want.set(ids[0], shown.get(ids[0])!);
				continue;
			}
			const key = ids.join(',');
			const g = placed.get(key) ?? groupMarker(key);
			want.set(key, g);
			let lng = 0;
			let lat = 0;
			for (const id of ids) {
				const p = byId.get(id)!;
				lng += p.lng / ids.length;
				lat += p.lat / ids.length;
			}
			const was = g.marker.getLngLat() as maplibregl.LngLat | undefined;
			if (was?.lng !== lng || was.lat !== lat) g.marker.setLngLat([lng, lat]);
			write(g.root.firstChild as HTMLElement, 'textContent', String(ids.length));
			write(g.root, 'title', ids.map((id) => shown.get(id)!.name.textContent).join('\n'));
		}
		for (const [key, p] of placed) {
			if (want.get(key) === p || touched.has(p.root)) continue;
			p.marker.remove();
			placed.delete(key);
		}
		for (const [key, p] of want) {
			if (placed.has(key)) continue;
			p.marker.addTo(m);
			placed.set(key, p);
		}
	}

	/** A write is a change to the page even when the text stays the same. */
	function write(el: HTMLElement, what: 'textContent' | 'title', text: string): void {
		if (el[what] === text) return;
		el[what] = text;
		// Else MapLibre names the marker "Map marker" to a screen reader.
		if (what === 'title') el.setAttribute('aria-label', text);
	}

	// The followed device stands where the camera looks (followPoint), set in the
	// follow's own frame. Released, it glides to its newest fix, or jumps over a long way.
	const GLIDE_MS = 600;
	const GLIDE_MAX_M = 300;
	let held: string | null = null;
	let glide = 0;

	function move(s: Shown, to: [number, number] | null): void {
		s.away = to;
		s.marker.setLngLat(to ?? s.at);
	}

	function release(s: Shown): void {
		const from = s.away;
		cancelAnimationFrame(glide);
		if (!from || haversineM(from[0], from[1], s.at[0], s.at[1]) > GLIDE_MAX_M) {
			move(s, null);
			return;
		}
		const start = performance.now();
		const step = (now: number) => {
			const f = Math.min(1, Math.max(0, (now - start) / GLIDE_MS));
			if (f === 1) return move(s, null);
			move(s, [from[0] + (s.at[0] - from[0]) * f, from[1] + (s.at[1] - from[1]) * f]);
			glide = requestAnimationFrame(step);
		};
		glide = requestAnimationFrame(step);
	}

	const unfollow = followPoint.subscribe((point) => {
		const key = point?.key ?? null;
		if (held !== null && held !== key) {
			const was = shown.get(held);
			if (was) release(was);
			held = null;
		}
		const s = key === null ? undefined : shown.get(key);
		if (!point || !s) return;
		if (held === null) cancelAnimationFrame(glide);
		held = key;
		move(s, [point.lng, point.lat]);
	});

	// A pan brings other devices into view; the rest changes screen distances.
	$effect(() => {
		const m = map;
		if (!m) return;
		let frame = 0;
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(() => ((frame = 0), layout(m)));
		};
		m.on('move', schedule);
		return () => {
			cancelAnimationFrame(frame);
			m.off('move', schedule);
		};
	});

	function create(e: IconEntry): Shown {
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
		onTap(root, () => {
			const key = deviceRefKey({ serverId: e.serverId, deviceId: e.deviceId });
			selectDevice(key, window.location.pathname);
		});
		const at = e.coordinates as [number, number];
		const marker = new maplibregl.Marker({ element: root, anchor: 'center' }).setLngLat(at);
		return { marker, icon, name, root, at, away: null, color: '' };
	}

	$effect(() => {
		const m = map;
		if (!m) return;
		const entries = $iconLayer_data;
		const status = $LiveData.devices;
		const categories = $deviceCategories;
		const followed = $followDevice;
		followedId = followed;
		const seen = new Set<string>();
		for (const e of entries) {
			const key = deviceRefKey({ serverId: e.serverId, deviceId: e.deviceId });
			seen.add(key);
			const s = shown.get(key) ?? create(e);
			shown.set(key, s);
			const at = e.coordinates as [number, number];
			if (s.at[0] !== at[0] || s.at[1] !== at[1]) {
				s.at = at;
				if (!s.away) s.marker.setLngLat(at);
			}
			const label = e.name ?? String(e.deviceId);
			write(s.name, 'textContent', label);
			const category = status?.[key]?.category ?? categories[key] ?? e.category;
			const glyph = ICONS[category ?? ''] ?? DEFAULT_ICON;
			write(s.icon, 'textContent', glyph);
			const color = STATUS[status?.[key]?.status ?? ''] ?? NEUTRAL;
			if (s.color !== color) s.icon.style.color = s.color = color;
			s.root.classList.toggle('followed', followed === key);
			write(
				s.root,
				'title',
				followed === key ? `${label}: stop following (Esc)` : `${label}: follow`
			);
		}
		for (const id of shown.keys()) if (!seen.has(id)) shown.delete(id);
		layout(m);
	});

	onDestroy(() => {
		unfollow();
		cancelAnimationFrame(glide);
		for (const p of placed.values()) p.marker.remove();
		placed.clear();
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
		/* theme-lint: data colour (device markers on the map) */
		background: #fff;
		/* theme-lint: data colour (device markers on the map) */
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
	}
	:global(.ldm.followed .ldm-dot) {
		box-shadow:
			0 0 0 3px var(--km-accent),
			/* theme-lint: data colour (device markers on the map) */ 0 1px 3px rgba(0, 0, 0, 0.45);
	}
	:global(.ldm-group .ldm-dot) {
		width: 34px;
		height: 34px;
		font:
			700 13px system-ui,
			sans-serif;
		/* theme-lint: data colour (device markers on the map) */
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
		/* theme-lint: data colour (device markers on the map) */
		color: #fff;
		text-shadow:
			/* theme-lint: data colour (device markers on the map) */
			0 0 2px #000,
			0 0 2px #000,
			0 0 3px #000;
		pointer-events: none;
	}
</style>
