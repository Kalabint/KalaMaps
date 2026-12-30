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
  While a device is followed it is drawn behind its newest fix, and every other
  one is drawn where it was at that same fix time (followPoint.ts), between its
  own fixes; one whose clock is plainly another, and any without a follow, goes
  to its newest fix.
  A marker in view never jumps. A device that is not followed glides to its
  next fix over the time since its last one, or in a moment after a silence;
  over a long way it fades out and in again at its new place. Out of view, and
  where less motion is asked for, it is set there at once.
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
		type FollowPoint,
		type IconEntry
	} from '$lib/stores/shared';
	import { haversineM } from '$lib/utils/flybyCorridor';
	import { pairBelow } from '$lib/utils/flybyPlayback';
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
		/** Where the device is drawn: the follow's point, or on the way to `at`. */
		away: [number, number] | null;
		/** The screen pixel it was last drawn at on the way. */
		px: string;
		/** Its newest fix's time, and the local time that fix arrived. */
		fix: string | undefined;
		heard: number;
		/** Its newest fixes by their time, oldest first. */
		track: { t: number; lng: number; lat: number }[];
		/** Its fix times are not this clock's: it is not drawn at the followed one's moment. */
		otherClock: boolean;
		/** Drawn at the followed one's moment. */
		synced: boolean;
		/** What is left of the way there from where it was drawn before. */
		across: { lng: number; lat: number; start: number; ms: number } | null;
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
		laidAt = performance.now();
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

	// One frame loop moves every gliding marker. It writes a marker only when that
	// is on the map and has reached another pixel; the groups follow a few times a
	// second, not with every frame.
	const RELEASE_MS = 600;
	const GLIDE_MAX_M = 300;
	/** A device heard from this long ago was silent: its way is not spread over that time. */
	const GLIDE_MAX_MS = 15_000;
	const LAYOUT_MS = 250;
	/** A shorter way on screen than this is no jump. */
	const HOP_PX = 2;
	const gliding = new Map<Shown, { from: [number, number]; start: number; ms: number }>();
	/** Markers fading out, to be set at their newest fix. */
	const fading = new Map<Shown, ReturnType<typeof setTimeout>>();
	/** With more than these on the way they are moved 15 times a second: every frame costs a phone more. */
	const MANY = 50;
	const MANY_STEP_MS = 66;
	let frame = 0;
	let laidAt = 0;
	let steppedAt = 0;

	function draw(s: Shown): void {
		s.marker.setLngLat(s.away ?? s.at);
	}

	/** Set the device at `to` at once; null: at its newest fix. */
	function move(s: Shown, to: [number, number] | null): void {
		gliding.delete(s);
		unfade(s);
		s.away = to;
		draw(s);
	}

	function opacity(s: Shown, value: '0' | ''): void {
		s.name.style.opacity = s.dot.style.opacity = value;
	}

	function unfade(s: Shown): void {
		clearTimeout(fading.get(s));
		if (fading.delete(s)) opacity(s, '');
	}

	/** Out at `from`, in again at the newest fix there is by then. */
	function fadeAcross(s: Shown, from: [number, number]): void {
		gliding.delete(s);
		s.away = from;
		s.across = null;
		draw(s);
		opacity(s, '0');
		fading.set(
			s,
			setTimeout(() => {
				move(s, s.synced ? placeAt(s, moment) : null);
				if (map) layout(map);
			}, FADE.ms)
		);
	}

	const pixel = ({ x, y }: { x: number; y: number }) => `${Math.round(x)},${Math.round(y)}`;

	/** Take the device from `from` to its newest fix in `ms`. */
	function glide(s: Shown, from: [number, number], ms: number): void {
		const m = map;
		// A fade under way ends at the newest fix.
		if (fading.has(s)) return;
		if (!m || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
			return move(s, null);
		const start = onScreen(m, from);
		const end = onScreen(m, s.at);
		if (!inView(m, start) && !inView(m, end)) return move(s, null);
		if (haversineM(from[0], from[1], s.at[0], s.at[1]) > GLIDE_MAX_M) {
			// A grouped one is not on the map: its group says where it is.
			if (placed.get(s.key) !== s || Math.hypot(end.x - start.x, end.y - start.y) < HOP_PX)
				return move(s, null);
			return fadeAcross(s, from);
		}
		if (!(ms <= GLIDE_MAX_MS)) ms = RELEASE_MS;
		s.away = from;
		s.px = pixel(start);
		gliding.set(s, { from, start: performance.now(), ms });
		frame ||= requestAnimationFrame(step);
	}

	function step(now: number): void {
		frame = 0;
		const m = map;
		if (!m) return;
		if (gliding.size > MANY && now - steppedAt < MANY_STEP_MS) {
			frame = requestAnimationFrame(step);
			return;
		}
		steppedAt = now;
		for (const [s, { from, start, ms }] of gliding) {
			const f = Math.min(1, Math.max(0, (now - start) / ms));
			if (f === 1) {
				move(s, null);
				continue;
			}
			s.away = [from[0] + (s.at[0] - from[0]) * f, from[1] + (s.at[1] - from[1]) * f];
			if (placed.get(s.key) !== s) continue;
			const px = pixel(onScreen(m, s.away));
			if (px === s.px) continue;
			s.px = px;
			draw(s);
		}
		if (!gliding.size || now - laidAt >= LAYOUT_MS) layout(m);
		if (gliding.size) frame = requestAnimationFrame(step);
	}

	// The other devices while one is followed: at the fix time its sample is at.
	/** Arrival and fix time further apart than this: the device has a clock of its own. */
	const OTHER_CLOCK_MS = 60_000;
	/** The fix time moving further than this from one frame to the next is another moment. */
	const MOMENT_STEP_MS = 5000;
	const TRACK_MS = 30_000;
	const TRACK_MAX = 300;
	/** The fix time shown, and whose follow it is; NaN without. */
	let moment = NaN;
	let momentKey: string | null = null;
	let syncedAt = 0;

	/** Add the fixes of an update to the device's own; those not newer are left out. */
	function record(s: Shown, e: IconEntry): void {
		for (const f of e.fixes ?? [{ ...e, fixTime: e.timestamp }]) {
			const t = Date.parse(f.fixTime ?? '');
			const [lng, lat] = 'longitude' in f ? [f.longitude, f.latitude] : f.coordinates;
			const n = s.track.length;
			if (!Number.isFinite(t) || (n && t <= s.track[n - 1].t)) continue;
			// The second of a pair is no point of the way once a later fix is there.
			if (n > 2) {
				const [a, b, c] = s.track.slice(-3);
				if (c.t - b.t < pairBelow(b.t - a.t)) s.track.pop();
			}
			s.track.push({ t, lng, lat });
			s.otherClock = Math.abs(Date.now() - t) > OTHER_CLOCK_MS;
		}
		const newest = s.track[s.track.length - 1];
		if (!newest) return;
		// Back to the moment shown, however old that is.
		const keep = Math.min(newest.t - TRACK_MS, moment || Infinity);
		while (s.track.length > TRACK_MAX || (s.track.length > 2 && s.track[1].t < keep))
			s.track.shift();
	}

	/** The place at fix time `t`: between the fixes around it, at the ends the first and newest. */
	function placeAt(s: Shown, t: number): [number, number] {
		let i = s.track.length - 1;
		while (i > 0 && s.track[i - 1].t >= t) i--;
		const b = s.track[i];
		const a = s.track[i - 1];
		if (!b) return s.at;
		if (!a || t >= b.t) return [b.lng, b.lat];
		const f = Math.max(0, (t - a.t) / (b.t - a.t));
		return [a.lng + (b.lng - a.lng) * f, a.lat + (b.lat - a.lat) * f];
	}

	/** Go on from where the marker is to its place at the moment, over `ms`. */
	function cross(s: Shown, ms: number, now: number): void {
		const from = s.away ?? s.at;
		const to = placeAt(s, moment);
		s.across = null;
		if (from[0] === to[0] && from[1] === to[1]) return;
		const m = map;
		if (!m || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
		if (haversineM(from[0], from[1], to[0], to[1]) > GLIDE_MAX_M) {
			if (placed.get(s.key) === s && inView(m, onScreen(m, from))) fadeAcross(s, from);
			return;
		}
		s.across = { lng: from[0] - to[0], lat: from[1] - to[1], start: now, ms };
	}

	/** Set every other device to the moment of this follow frame; without one, release them. */
	function sync(point: FollowPoint | null): void {
		const followed = point?.key == null ? undefined : shown.get(point.key);
		const t = followed && !followed.otherClock ? point!.ts : NaN;
		const now = performance.now();
		const another = point?.key !== momentKey || Math.abs(t - moment) > MOMENT_STEP_MS;
		if (!another && shown.size > MANY && now - syncedAt < MANY_STEP_MS) return;
		moment = t;
		momentKey = point?.key ?? null;
		syncedAt = now;
		let any = false;
		for (const s of shown.values()) {
			if (s.key === held) {
				s.synced = false;
				continue;
			}
			if (Number.isNaN(t) || s.otherClock || !s.track.length) {
				if (!s.synced) continue;
				s.synced = false;
				if (s.away) glide(s, s.away, RELEASE_MS);
				continue;
			}
			any = true;
			if (fading.has(s)) continue;
			if (!s.synced || another) {
				s.synced = true;
				gliding.delete(s);
				cross(s, RELEASE_MS, now);
				if (fading.has(s)) continue;
			}
			const to = placeAt(s, t);
			const rest = s.across ? 1 - (now - s.across.start) / s.across.ms : 0;
			if (rest <= 0) s.across = null;
			s.away = [to[0] + (s.across?.lng ?? 0) * rest, to[1] + (s.across?.lat ?? 0) * rest];
			const m = map;
			if (!m || placed.get(s.key) !== s) continue;
			const px = pixel(onScreen(m, s.away));
			if (px === s.px) continue;
			s.px = px;
			draw(s);
		}
		if (any && map && now - laidAt >= LAYOUT_MS) layout(map);
	}

	// The followed device stands where the camera looks (followPoint), set in the
	// follow's own frame. Released, it glides to its newest fix.
	let held: string | null = null;
	/** How far from the follow's point a marker was when the follow took it, closed in RELEASE_MS. */
	let taken: { lng: number; lat: number; start: number } | null = null;

	const unfollow = followPoint.subscribe((point) => {
		const key = point?.key ?? null;
		if (held !== null && held !== key) {
			const was = shown.get(held);
			if (was?.away) glide(was, was.away, RELEASE_MS);
			held = null;
		}
		const s = key === null ? undefined : shown.get(key);
		if (!point || !s) return sync(point);
		if (held !== key) {
			const [lng, lat] = s.away ?? [point.lng, point.lat];
			taken = { lng: lng - point.lng, lat: lat - point.lat, start: performance.now() };
		}
		held = key;
		let rest = taken ? 1 - (performance.now() - taken.start) / RELEASE_MS : 0;
		if (rest <= 0) {
			taken = null;
			rest = 0;
		}
		move(s, [point.lng + (taken?.lng ?? 0) * rest, point.lat + (taken?.lat ?? 0) * rest]);
		sync(point);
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
		const heard = performance.now();
		const fix = e.timestamp;
		name.style.transition = dot.style.transition = `opacity ${FADE.ms}ms`;
		const s: Shown = {
			...{ marker, key, dot, icon, name, root, at, fix, heard },
			...{ away: null, px: '', color: '', track: [], otherClock: false },
			...{ synced: false, across: null }
		};
		record(s, e);
		return s;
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
			const now = performance.now();
			let since = Infinity;
			let was: [number, number] | null = null;
			if (s.fix !== e.timestamp) {
				since = now - s.heard;
				s.fix = e.timestamp;
				s.heard = now;
				if (s.synced) was = placeAt(s, moment);
				record(s, e);
			}
			const from = s.away ?? s.at;
			const moved = s.at[0] !== at[0] || s.at[1] !== at[1];
			s.at = at;
			if (s.synced) {
				// A feed that stood at its newest fix, short of the moment: on from there.
				const to = was && placeAt(s, moment);
				if (to && (to[0] !== was![0] || to[1] !== was![1]))
					cross(s, since <= GLIDE_MAX_MS ? since : RELEASE_MS, now);
			} else if (moved && key !== held) glide(s, from, since);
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
			gliding.delete(s);
			unfade(s);
			shown.delete(id);
		}
		layout(m);
	});

	onDestroy(() => {
		unfollow();
		cancelAnimationFrame(frame);
		gliding.clear();
		for (const s of fading.keys()) unfade(s);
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
