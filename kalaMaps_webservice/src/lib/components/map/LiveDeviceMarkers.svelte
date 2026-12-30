<!--
  Live device markers, as Traccar draws them (traccar-web map/core
  preloadImages.js): a white circle with the category's icon, tinted by the
  connection status, and the name above. DOM markers, so they sit over the
  deck.gl canvas and need no picking. A click follows the device; a click on
  the followed one stops following. Below GROUP_MAX_ZOOM, markers within
  GROUP_PX of each other show as one circle with their count (markerGroups.ts);
  a click on it ends the follow, which would take the camera back, and zooms to
  them. The followed device is never grouped.
  MapLibre writes the place of every marker on the map in every frame that moves
  it, so only what can be seen is on the map: no grouped device, nothing outside
  the view. Texts and colours are written only when they change.
  A marker stands where its device is now: it runs on from the newest fix
  (followEngine, one engine per device, liveMotion). The followed one is drawn
  by the follow's frame from that same engine. A marker in view never jumps:
  over a long way it fades out and in again. Where less motion is asked for it
  stands at its newest fix.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { selectDevice } from '$lib/stores/cardDismissed';
	import * as maplibregl from 'maplibre-gl';
	import { groupPoints } from '$lib/utils/markerGroups';
	import { deviceRefKey } from '$lib/deviceRef';
	import { deviceInfo } from '$lib/stores/deviceInfo';
	import { categoryIcon } from '$lib/utils/deviceLooks';
	import {
		deviceData,
		followDevice,
		followPoint,
		iconLayer_data,
		type IconEntry
	} from '$lib/stores/shared';
	import { haversineM } from '$lib/utils/flybyCorridor';
	import type { FollowEngine } from '$lib/utils/follow/followEngine';
	import { dropMotion, followFixes, motionOf } from '$lib/utils/follow/liveMotion';
	import { FADE } from '$lib/utils/fade';

	import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';

	let {
		map,
		viewport = null
	}: {
		map: maplibregl.Map | null;
		/** Moves the camera for a group's click (no raw map camera calls). */
		viewport?: ViewportManager | null;
	} = $props();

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
		key: string;
		dot: HTMLSpanElement;
		icon: HTMLSpanElement;
		name: HTMLSpanElement;
		/** The newest fix. The marker's own place is moved to the world copy in view. */
		at: [number, number];
		/** Where the device is drawn; null: at its newest fix. */
		away: [number, number] | null;
		/** The screen pixel it was last drawn at on the way. */
		px: string;
		/** Its newest fix's time. */
		fix: string | undefined;
		motion: FollowEngine;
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
		root.setAttribute('role', 'button');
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
			// Before the fit: ending a follow stops the camera's running move.
			followDevice.set(null);
			viewport?.fitBounds([sw, ne], { padding: 80, maxZoom: GROUP_MAX_ZOOM });
		});
		return { marker: new maplibregl.Marker({ element: root, anchor: 'center' }), root };
	}

	/** The place on screen, in the world copy next to the centre, as MapLibre puts a marker. */
	function onScreen(m: maplibregl.Map, at: [number, number]) {
		const lng = at[0] + 360 * Math.round((m.getCenter().lng - at[0]) / 360);
		const { x, y } = m.project([lng, at[1]]);
		return { lng, lat: at[1], x, y };
	}

	function inView(m: maplibregl.Map, { x, y }: { x: number; y: number }): boolean {
		const { clientWidth: width, clientHeight: height } = m.getContainer();
		return x >= -MARGIN_PX && y >= -MARGIN_PX && x <= width + MARGIN_PX && y <= height + MARGIN_PX;
	}

	/** Put the devices and groups in view on the map and take everything else off it. */
	function layout(m: maplibregl.Map): void {
		laidAt = Date.now();
		const points = [...shown].map(([id, s]) => ({ id, ...onScreen(m, s.away ?? s.at) }));
		const byId = new Map(points.map((p) => [p.id, p]));
		const sets =
			m.getZoom() >= GROUP_MAX_ZOOM
				? points.map((p) => [p.id])
				: groupPoints(points, GROUP_PX, new Set(followedId === null ? [] : [followedId]));
		const want = new Map<string, Placed>();
		for (const ids of sets) {
			// A group's members are within GROUP_PX of its first.
			if (!inView(m, byId.get(ids[0])!)) continue;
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
			// A device that moved while off the map.
			const s = shown.get(key);
			if (s) draw(s);
			p.marker.addTo(m);
			if (s && key !== held && !lessMotion()) run(s);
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

	// One frame loop moves every marker whose engine has something to do. It writes
	// a marker only when that is on the map and has reached another pixel; the
	// groups follow a few times a second, not with every frame.
	const FADE_OVER_M = 300;
	const LAYOUT_MS = 250;
	/** A shorter way on screen than this is no jump. */
	const HOP_PX = 2;
	/** With more than these on the way they are moved 15 times a second: every frame costs a phone more. */
	const MANY = 50;
	const MANY_STEP_MS = 66;
	const moving = new Set<Shown>();
	/** Markers fading out, to be set at their place. */
	const fading = new Map<Shown, ReturnType<typeof setTimeout>>();
	let frame = 0;
	let laidAt = 0;
	let steppedAt = 0;

	function draw(s: Shown): void {
		s.marker.setLngLat(s.away ?? s.at);
	}

	const lessMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

	function run(s: Shown): void {
		moving.add(s);
		frame ||= requestAnimationFrame(step);
	}

	function opacity(s: Shown, value: '0' | ''): void {
		s.name.style.opacity = s.dot.style.opacity = value;
	}

	function unfade(s: Shown): void {
		clearTimeout(fading.get(s));
		if (fading.delete(s)) opacity(s, '');
	}

	/** Out where it is, in again where the device is by then. */
	function fadeAcross(s: Shown, from: [number, number]): void {
		moving.delete(s);
		s.away = from;
		draw(s);
		opacity(s, '0');
		fading.set(
			s,
			setTimeout(() => {
				unfade(s);
				s.motion.jump();
				s.away = null;
				draw(s);
				run(s);
				if (map) layout(map);
			}, FADE.ms)
		);
	}

	const pixel = ({ x, y }: { x: number; y: number }) => `${Math.round(x)},${Math.round(y)}`;

	/** A device's newest fix is new: what the marker, which stood at `was`, does about it. */
	function arrived(s: Shown, was: [number, number]): void {
		if (s.key === held || fading.has(s)) return;
		const m = map;
		const from = s.away;
		if (!m || lessMotion()) {
			moving.delete(s);
			s.motion.jump();
			s.away = null;
			draw(s);
			return;
		}
		const start = onScreen(m, from ?? was);
		const end = onScreen(m, s.at);
		// Out of view it is set, not run there.
		if (!inView(m, start) && !inView(m, end)) {
			moving.delete(s);
			s.motion.jump();
			s.away = null;
			draw(s);
			return;
		}
		if (
			haversineM((from ?? was)[0], (from ?? was)[1], s.at[0], s.at[1]) > FADE_OVER_M &&
			// A grouped one is not on the map: its group says where it is.
			placed.get(s.key) === s &&
			Math.hypot(end.x - start.x, end.y - start.y) >= HOP_PX
		)
			return fadeAcross(s, from ?? was);
		s.px = pixel(start);
		run(s);
	}

	function step(): void {
		frame = 0;
		const m = map;
		if (!m) return;
		const now = Date.now();
		if (moving.size > MANY && now - steppedAt < MANY_STEP_MS) {
			frame = requestAnimationFrame(step);
			return;
		}
		steppedAt = now;
		for (const s of moving) {
			const at = s.motion.step(now);
			if (!at || at.settled) moving.delete(s);
			if (!at) continue;
			s.away = [at.sample.longitude, at.sample.latitude];
			if (placed.get(s.key) !== s) continue;
			const px = pixel(onScreen(m, s.away));
			if (px === s.px) continue;
			s.px = px;
			draw(s);
		}
		if (!moving.size || now - laidAt >= LAYOUT_MS) layout(m);
		if (moving.size) frame = requestAnimationFrame(step);
	}

	// The followed device stands where the camera looks (followPoint), set in the
	// follow's own frame from the device's engine; released, the marker goes on with it.
	let held: string | null = null;

	const unfollow = followPoint.subscribe((point) => {
		const key = point?.key ?? null;
		if (held !== null && held !== key) {
			const was = shown.get(held);
			held = null;
			if (was) run(was);
		}
		const s = key === null ? undefined : shown.get(key);
		if (!point || !s) return;
		held = key;
		moving.delete(s);
		unfade(s);
		s.away = [point.lng, point.lat];
		draw(s);
	});

	// A pan brings other devices into view; the rest changes screen distances.
	$effect(() => {
		const m = map;
		if (!m) return;
		let due = 0;
		const schedule = () => {
			if (!due) due = requestAnimationFrame(() => ((due = 0), layout(m)));
		};
		m.on('move', schedule);
		return () => {
			cancelAnimationFrame(due);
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
		const key = deviceRefKey({ serverId: e.serverId, deviceId: e.deviceId });
		const motion = motionOf(key);
		name.style.transition = dot.style.transition = `opacity ${FADE.ms}ms`;
		return {
			...{ marker, key, dot, icon, name, root, at, motion },
			...{ away: null, px: '', color: '', fix: undefined }
		};
	}

	$effect(() => {
		const m = map;
		if (!m) return;
		const entries = $iconLayer_data;
		const listed = $deviceData;
		const followed = $followDevice;
		followedId = followed;
		const seen = new Set<string>();
		for (const e of entries) {
			const key = deviceRefKey({ serverId: e.serverId, deviceId: e.deviceId });
			seen.add(key);
			const s = shown.get(key) ?? create(e);
			shown.set(key, s);
			const at = e.coordinates as [number, number];
			const was = s.at;
			const moved = s.at[0] !== at[0] || s.at[1] !== at[1];
			const fresh = s.fix !== e.timestamp;
			s.at = at;
			s.fix = e.timestamp;
			if (fresh) s.motion.push(followFixes(e.fixes ?? []));
			if (fresh || moved) {
				if (moved && !s.away) draw(s);
				arrived(s, was);
			}
			const label = listed[key]?.name ?? e.name ?? String(e.deviceId);
			write(s.name, 'textContent', label);
			const glyph = categoryIcon(listed[key]?.category);
			write(s.icon, 'textContent', glyph);
			// The socket sends a state only when it changes: a silent device has the snapshot's.
			const color = STATUS[$deviceInfo.byDevice[key]?.status ?? ''] ?? NEUTRAL;
			if (s.color !== color) s.icon.style.color = s.color = color;
			s.root.classList.toggle('followed', followed === key);
			write(
				s.root,
				'title',
				followed === key ? `${label}: stop following (Esc)` : `${label}: follow`
			);
		}
		for (const [id, s] of shown) {
			if (seen.has(id)) continue;
			moving.delete(s);
			unfade(s);
			dropMotion(id);
			shown.delete(id);
		}
		layout(m);
	});

	onDestroy(() => {
		unfollow();
		cancelAnimationFrame(frame);
		moving.clear();
		for (const s of fading.keys()) unfade(s);
		for (const p of placed.values()) p.marker.remove();
		placed.clear();
		for (const id of shown.keys()) dropMotion(id);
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
