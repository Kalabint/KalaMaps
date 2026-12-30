<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'places-map',
		title: 'places',
		description: 'The roads driven and the places stayed at, on a map and day by day.',
		needs: [],
		defaultOn: true,
		order: 130,
		wide: true
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import { onDestroy, tick, untrack } from 'svelte';
	import type * as maplibregl from 'maplibre-gl';
	import { loadOnVisible } from '$lib/utils/loadOnVisible';
	import { startReconnect } from '$lib/utils/reconnect';
	import { rangeLabel } from '../helpers';
	import PlacesWeek from '../PlacesWeek.svelte';
	import {
		clockFn,
		cutDays,
		cutTrack,
		fmtHours,
		lineStyle,
		localDays,
		newGround,
		rangePlaces,
		roads,
		touches,
		type DriveLine,
		type PulseNewGround,
		type RangePlace
	} from '$lib/utils/pulsePlaces';
	import { pulseWindowBounds } from '$lib/utils/pulseWindow';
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
	import { fetchTrackWindow } from '$lib/utils/tripReplayApi';
	import type { PulseWidgetCtx, Trip } from '../types';
	import { loadDismissed, placeSheet, places } from '$lib/stores/places';
	import { placeAt, type DismissedPlace } from '$lib/utils/places';
	import type { MapPlace } from '$lib/utils/placesMap';
	import { cssColour, mapDark, themeVersion } from '$lib/theme';
	import { parseDeviceRefKey } from '$lib/deviceRef';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	// Above the sidebar and the bottom bar's account popup (both z-index 1000).
	const FULL_Z = 1100;
	/** Places listed; the rest fold into one line. */
	const TOP = 7;
	/** Places whose names the tiles are asked for, those with most time first. */
	const NAMED = 20;
	/** 64 m detail: about two pixels where a range fills the card. */
	const TRACK_ZOOM = 12;
	/**
	 * A patch as wide as the world filters nothing and has the high row cap, so a
	 * month keeps its detail, where a window read would step to far coarser levels.
	 */
	const WORLD = { west: -180, south: -90, east: 180, north: 90 };
	const DAY_MS = 86_400_000;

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
	/** The range's drives and their tracks. */
	let driven = $state.raw<{
		device: string;
		from: number;
		drives: Trip[];
		lines: DriveLine[];
	} | null>(null);
	let drivenStatus = $state<Status>('loading');
	const status = $derived<Status>(
		[groundStatus, readStatus, drivenStatus].includes('error')
			? 'error'
			: groundStatus === 'ok' && readStatus === 'ok' && drivenStatus === 'ok'
				? 'ok'
				: 'loading'
	);

	/** The map has no room for the new ground's label: the head carries the figure. */
	let noRoom = $state(false);
	/** What the map shows, for the names to be placed again after a move. */
	let onMap: import('$lib/utils/placesMap').PlacesMapData | null = null;

	/** The pressed day's index. */
	let day = $state<number | null>(null);
	/** The pressed place, by key and position: naming a spot changes its key. */
	let picked = $state.raw<{ key: string; lat: number; lon: number } | null>(null);
	let full = $state(false);
	let mapEl = $state<HTMLDivElement>();
	let map: maplibregl.Map | null = null;
	/** The layers' module, set once the map has them. */
	let layers = $state.raw<typeof import('$lib/utils/placesMap') | null>(null);
	// The card sits far down the page: MapLibre and the basemap are fetched as it comes near.
	let near = $state(false);
	let listWidth = $state(0);

	// Strings and numbers, so that nothing re-runs on a mere new ctx: live fixes and page
	// re-renders recreate it.
	const deviceKey = $derived(ctx.device.key);
	const tz = $derived(ctx.tz);
	const range = $derived(ctx.range);
	const deviceName = $derived(ctx.device.name);

	const first = $derived(pulseWindowBounds(tz, range).firstDay);
	const days = $derived(localDays(tz, first, range));
	const from = $derived(days[0].from);
	const to = $derived(days[days.length - 1].to);
	const clock = $derived(clockFn(tz));

	// Another range or device: a pressed day or place is not the same one.
	$effect(() => {
		void deviceKey;
		void range;
		day = null;
		picked = null;
	});

	// The rule of the places page (shared/foundPlaces), over this device's stays.
	const found = $derived(
		read?.device === deviceKey ? findPlaces(read.stays, $places, read.dismissed) : []
	);
	const words = $derived(homeAndWork(found, new Map([[deviceKey, deviceName]])));
	const ranged = $derived(rangePlaces(found, words, from, to));
	const shown = $derived(driven?.device === deviceKey && driven.from === from ? driven : null);

	const weekStays = $derived(cutDays(ranged.stays, days, clock));
	const weekDrives = $derived(
		cutDays(
			(shown?.drives ?? []).map((d) => ({ from: d.startedAt, to: d.endedAt })),
			days,
			clock
		)
	);

	/** The pressed place as the list has it now. */
	const sel = $derived.by(() => {
		if (!picked) return null;
		const { key, lat, lon } = picked;
		const all = ranged.places.map((r) => r.p);
		return all.find((p) => p.key === key) ?? placeAt(all, lat, lon);
	});

	const naming = placeNaming(() => words);
	/** The user's name, else the places page's suggestion, which is a guess. */
	const nameOf = (p: FoundPlace) =>
		p.place
			? { text: p.place.name, guess: false }
			: { text: naming.suggestion(p)?.name, guess: true };

	/** What the map shows: the whole range, or the pressed day alone. */
	const dayPlaces = $derived.by(() => {
		if (day === null) return ranged.places;
		const d = days[day];
		return ranged.places.filter((r) => r.p.stays.some((s) => touches(s, d.from, d.to)));
	});
	const mapRoads = $derived.by(() => {
		const d = day === null ? null : days[day];
		const lines = (shown?.lines ?? []).filter(
			(l) => !d || (l.startedAt < d.to && l.endedAt > d.from)
		);
		return roads(lines.map((l) => l.points));
	});
	const fresh = $derived(ground ? newGround(ground.newCells, ground.totalEver) : null);
	const mapPlaces = $derived(
		dayPlaces.map(({ p, kind }): MapPlace => {
			const n = nameOf(p);
			return { key: p.key, lat: p.lat, lon: p.lon, kind, name: n.text, guess: n.guess };
		})
	);

	// The pressed place is listed also from further down, so that it can be edited.
	const listed = $derived(ranged.places.filter((r, i) => i < TOP || r.p === sel));
	const rest = $derived.by(() => {
		const others = ranged.places.filter((r) => !listed.includes(r));
		const timed = others.filter((r) => r.ms !== null);
		return {
			n: others.length,
			ms: timed.length ? timed.reduce((a, r) => a + r.ms!, 0) : null,
			visits: others.reduce((a, r) => a + r.visits, 0)
		};
	});
	const columns = $derived.by(() => {
		const n = listWidth >= 760 ? 3 : listWidth >= 500 ? 2 : 1;
		const per = Math.ceil(listed.length / n);
		return Array.from({ length: n }, (_, i) => listed.slice(i * per, (i + 1) * per)).filter(
			(c) => c.length
		);
	});

	// Tiles are asked only for what the card shows.
	$effect(() => {
		if (!near) return;
		for (const { p } of dayPlaces.slice(0, NAMED)) void naming.ask(p);
		for (const { p } of listed) void naming.ask(p);
	});

	const pressDay = (i: number) => (day = day === i ? null : i);
	const pressPlace = (p: FoundPlace) =>
		(picked = sel?.key === p.key ? null : { key: p.key, lat: p.lat, lon: p.lon });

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
			})
			.catch((e) => {
				if (ac.signal.aborted || (e as Error).name === 'AbortError') return;
				ground = null;
				groundStatus = 'error';
			});
		return () => ac.abort();
	});

	// The last year, the places page's default, so that both find the same spots, and
	// Home and Work need weeks of them. The range only picks what is shown.
	$effect(() => {
		const device = deviceKey;
		const ac = new AbortController();
		readStatus = 'loading';
		const [since, now] = lastYear(new Date());
		const q = new URLSearchParams({ device, from: since.toISOString(), to: now.toISOString() });
		const stays = fetch(`/api/places/stays?${q}`, { signal: ac.signal }).then((r) => {
			if (!r.ok) throw new Error(String(r.status));
			return r.json() as Promise<{ stays: StayRow[] }>;
		});
		Promise.all([stays, loadDismissed()])
			.then(([body, dismissed]) => {
				if (ac.signal.aborted) return;
				read = { device, stays: body.stays.map((r) => stayOfRow(device, r)), dismissed };
				readStatus = 'ok';
			})
			.catch(() => {
				if (ac.signal.aborted) return;
				read = null;
				readStatus = 'error';
			});
		return () => ac.abort();
	});

	// The drives, then one track over all of them.
	$effect(() => {
		const device = deviceKey;
		const start = from;
		const end = to;
		const zone = tz;
		const ref = parseDeviceRefKey(device);
		if (!ref) return;
		const ac = new AbortController();
		drivenStatus = 'loading';
		const load = async () => {
			// A day early, for a drive that runs into the range.
			const q = new URLSearchParams({
				device,
				tz: zone,
				from: new Date(start - DAY_MS).toISOString(),
				to: new Date(end).toISOString()
			});
			const r = await fetch(`/api/drives?${q}`, { signal: ac.signal });
			if (!r.ok) throw new Error(String(r.status));
			const body = (await r.json()) as { drives: Trip[] };
			const drives = body.drives.filter((d) => d.endedAt > start && d.startedAt < end);
			let lines: DriveLine[] = [];
			if (drives.length) {
				const track = await fetchTrackWindow(
					ref.deviceId,
					ref.serverId,
					new Date(Math.min(...drives.map((d) => d.startedAt)) - 1000),
					new Date(Math.max(...drives.map((d) => d.endedAt)) + 1000),
					TRACK_ZOOM,
					{ bbox: WORLD, signal: ac.signal }
				);
				lines = cutTrack(track.positions, drives);
			}
			return { device, from: start, drives, lines };
		};
		load()
			.then((d) => {
				if (ac.signal.aborted) return;
				driven = d;
				drivenStatus = 'ok';
			})
			.catch(() => {
				if (ac.signal.aborted) return;
				driven = null;
				drivenStatus = 'error';
			});
		return () => ac.abort();
	});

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

	/** What the camera was last put on: it moves for new data and a pressed day only. */
	let fitted = '';

	$effect(() => {
		const el = mapEl;
		if (!el || !near) return;
		let dead = false;
		let made: maplibregl.Map | null = null;
		const build = ([{ createKalaMap }, mod]: [
			typeof import('$lib/utils/mapInit'),
			typeof import('$lib/utils/placesMap')
		]) => {
			if (dead) return;
			const m = createKalaMap(el, { longitude: 8.2, latitude: 46.8, zoom: 6 });
			if (!m) return;
			map = made = m;
			// Already full screen if the module arrived after the tap.
			setGestures(m, full);
			m.on('load', () => {
				if (dead) return;
				mod.addPlacesLayers(m);
				const under = (point: maplibregl.Point) =>
					m.queryRenderedFeatures(point, { layers: mod.DOT_LAYERS })[0]?.properties;
				m.on('moveend', () => {
					if (onMap) noRoom = !mod.arrangeNames(m, onMap);
				});
				m.on('click', (e) => {
					const key = under(e.point)?.key;
					const r = ranged.places.find((q) => q.p.key === key);
					if (r) pressPlace(r.p);
				});
				m.on('mousemove', (e) => {
					const hit = under(e.point);
					m.getCanvas().style.cursor = hit?.key ? 'pointer' : '';
					m.getCanvas().title = hit?.ground ?? '';
				});
				layers = mod;
			});
		};
		void Promise.all([import('$lib/utils/mapInit'), import('$lib/utils/placesMap')]).then(
			build,
			() => startReconnect(location.href)
		);
		return () => {
			dead = true;
			layers = null;
			onMap = null;
			noRoom = false;
			fitted = '';
			made?.remove();
			map = null;
		};
	});

	// The base map's look and the app's mode can differ: each colour is read for its ground.
	$effect(() => {
		void $themeVersion;
		const dark = $mapDark;
		if (!layers || !map) return;
		const probe = document.createElement('span');
		probe.className = dark ? 'km-on-dark' : 'km-on-bright';
		probe.hidden = true;
		map.getContainer().appendChild(probe);
		layers.paintPlacesLayers(map, cssColour, (name) => {
			probe.style.color = `var(${name})`;
			return getComputedStyle(probe).color;
		});
		probe.remove();
	});

	$effect(() => {
		if (!layers || !map) return;
		onMap = {
			roads: mapRoads,
			places: mapPlaces,
			ground: day === null ? fresh : null,
			picked: sel?.key ?? null
		};
		layers.setPlacesData(map, onMap);
		noRoom = !layers.arrangeNames(map, onMap);
	});

	/** A number per loaded answer, to tell one load from the next. */
	const loads = new WeakMap<object, number>();
	let loadCount = 0;
	const loadId = (o: object | null) => {
		if (!o) return 0;
		if (!loads.has(o)) loads.set(o, ++loadCount);
		return loads.get(o);
	};

	/** Every place and drive of what is shown. */
	function frame() {
		if (!layers || !map) return;
		const points: (readonly number[])[] = mapRoads.flatMap((r) => r.points);
		for (const p of mapPlaces) points.push([p.lon, p.lat]);
		if (day === null && fresh) for (const poly of fresh.rings) points.push(...poly[0]);
		const bounds = layers.boundsOf(points);
		if (!bounds) return;
		// eslint-disable-next-line no-restricted-syntax -- standalone card map, no ViewportManager or followed camera
		map.fitBounds(bounds, { padding: 36, maxZoom: 15, duration: 0 });
	}

	$effect(() => {
		if (!layers || status !== 'ok' || !shown) return;
		const key = [loadId(shown), loadId(read), loadId(ground), day].join();
		if (key === fitted) return;
		fitted = key;
		untrack(frame);
	});

	// The same map element changes layout; maplibre needs to be told its size.
	let wasFull = false;
	$effect(() => {
		const f = full;
		if (!map) return;
		setGestures(map, f);
		if (f === wasFull) return;
		wasFull = f;
		void tick().then(() => {
			map?.resize();
			untrack(frame);
		});
	});

	$effect(() => {
		if (!full && day === null && !picked) return;
		const onKey = (e: KeyboardEvent) => {
			// The naming sheet closes itself first.
			if (e.key !== 'Escape' || e.defaultPrevented || $placeSheet) return;
			e.preventDefault();
			if (day !== null || picked) {
				day = null;
				picked = null;
			} else full = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	onDestroy(() => {
		full = false;
	});

	// The device's last answer, also while another range loads: the map stays in the page.
	const held = $derived(driven?.device === deviceKey ? driven : null);
	const hasDrives = $derived(!!held?.drives.length);
	// Not before the drives: the map would come in above the week and push it down.
	const hasWeek = $derived(
		(!!held || drivenStatus === 'error') && (ranged.places.length > 0 || ranged.stays.length > 0)
	);
</script>

{#snippet row(r: RangePlace)}
	{@const n = nameOf(r.p)}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="pl" class:faded={sel && sel !== r.p} onclick={() => pressPlace(r.p)}>
		<i class={r.kind}></i>
		<span class="who">
			<button
				type="button"
				class="name"
				class:guess={n.guess && n.text}
				aria-pressed={sel === r.p}
				aria-label="{n.text ?? 'No name yet'}, {fmtHours(r.ms)} hours, {r.visits} visits"
				onclick={(e) => {
					e.stopPropagation();
					pressPlace(r.p);
				}}>{n.text ?? 'No name yet'}</button
			>
			{#if sel === r.p}
				<button
					type="button"
					class="txt"
					onclick={(e) => {
						e.stopPropagation();
						// Held by position, so that the named place stays the pressed one.
						picked = { key: r.p.key, lat: r.p.lat, lon: r.p.lon };
						placeSheet.set(naming.sheetFor(r.p));
					}}>Edit place</button
				>
			{/if}
		</span>
		<span class="num">{fmtHours(r.ms)}</span>
		<span class="num quiet">{r.visits}</span>
	</div>
{/snippet}

<section class="card pm" class:full style:--pm-z={FULL_Z} aria-label="Places">
	<div class="card-head">
		<h3>places</h3>
		<span class="head-r">
			{#if fresh && day === null && (noRoom || (!!held && !hasDrives))}
				<span class="muted" title={fresh.title}>{fresh.label}</span>
			{/if}
			<span class="muted">{rangeLabel(ctx.range)}</span>
			<button type="button" class="txt" onclick={() => (full = !full)}>
				{full ? 'Close' : 'Full screen'}
			</button>
		</span>
	</div>
	{#if status === 'loading' && !hasWeek}
		<p class="hint">Loading places.</p>
	{:else if status === 'error'}
		<p class="hint">Places could not be loaded.</p>
	{:else if status === 'ok' && !hasWeek && !hasDrives}
		<p class="hint">
			{read?.stays.length
				? 'No places in this range.'
				: 'No places yet. They appear once the device has stayed somewhere.'}
		</p>
	{/if}
	{#if hasDrives}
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
	{/if}
	{#if hasWeek}
		<PlacesWeek
			{days}
			stays={weekStays}
			drives={weekDrives}
			style={lineStyle(range)}
			{nameOf}
			{day}
			place={sel?.key ?? null}
			onDay={pressDay}
			onPlace={pressPlace}
		/>
		<div class="places" bind:clientWidth={listWidth}>
			{#each columns as column, i (i)}
				<div class="col">
					<div class="pl hd">
						<span></span><span></span><span class="num">hours</span><span class="num">visits</span>
					</div>
					{#each column as r (r.p.key)}{@render row(r)}{/each}
				</div>
			{/each}
		</div>
		{#if rest.n}
			<div class="pl rest">
				<span></span>
				<span class="who">{rest.n} other {rest.n === 1 ? 'place' : 'places'}</span>
				<span class="num">{fmtHours(rest.ms)}</span>
				<span class="num">{rest.visits}</span>
			</div>
		{/if}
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
	/* 460 px high, and no higher than wide on a phone. */
	.map {
		width: 100%;
		aspect-ratio: 1;
		max-height: 460px;
		margin-top: 8px;
		border-radius: 7px;
		overflow: hidden;
		background: var(--km-surface-deep);
	}
	.places {
		display: flex;
		align-items: flex-start;
		gap: 24px;
		margin-top: 14px;
	}
	.col {
		flex: 1;
		min-width: 0;
	}
	.pl {
		display: grid;
		grid-template-columns: 10px minmax(0, 1fr) 40px 40px;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		border-top: 1px solid var(--km-divider-soft);
		font-size: 12.5px;
		cursor: pointer;
	}
	.pl.hd {
		min-height: 18px;
		border-top: 0;
		color: var(--km-text-muted);
		font-size: 10.5px;
		cursor: default;
	}
	.pl.rest {
		color: var(--km-text-muted);
		cursor: default;
	}
	.pl.faded {
		opacity: 0.4;
	}
	.pl i {
		width: 10px;
		height: 10px;
		border-radius: 3px;
	}
	.pl i.home {
		background: var(--km-place-home);
	}
	.pl i.work {
		background: var(--km-place-work);
	}
	.pl i.other {
		background: var(--km-place-other);
	}
	.who {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.who .txt {
		flex: none;
		min-height: 28px;
	}
	.name {
		min-width: 0;
		overflow: hidden;
		padding: 0;
		background: none;
		border: 0;
		color: var(--km-text);
		font: inherit;
		text-align: left;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.guess {
		font-style: italic;
	}
	.num {
		font-variant-numeric: tabular-nums;
		text-align: right;
	}
	.quiet {
		color: var(--km-text-muted);
	}

	/* The same elements, laid over the viewport: no second map, no reparenting. */
	.card.full {
		position: fixed;
		inset: 0;
		z-index: var(--pm-z);
		overflow-y: auto;
		padding: 12px 14px;
		border: 0;
		border-radius: 0;
		background: var(--km-surface-sunk);
	}
	.card.full .map {
		height: 60vh;
		height: 60dvh;
		aspect-ratio: auto;
		max-height: none;
	}
</style>
