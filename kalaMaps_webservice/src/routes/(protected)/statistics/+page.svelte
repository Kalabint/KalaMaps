<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import StatsFrame from '$lib/components/stats/StatsFrame.svelte';
	import { STATS_TOOLS, rememberStatsTool, statsMenuRequest } from '$lib/components/stats/tools';
	import { deviceRefKey } from '$lib/deviceRef';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { ago } from '$lib/utils/settingsPage';
	import { urlSlice } from '$lib/utils/urlState';
	import { defaultPulseDevice } from '$lib/utils/pulseWindow';
	import { runsForTrips, type TripRun } from '$lib/utils/tripRuns';
	import { buildTrackSegments } from '$lib/utils/follow/pathClick';
	import { trackLineLayers } from '$lib/utils/trackLine';
	import { speedColorKmh } from '$lib/utils/colormap';
	import type { TrackPoint } from '$lib/utils/follow/trackLod';
	import TripMap from '$lib/components/map/TripMap.svelte';
	import { page } from '$app/stores';

	/** Only `serverNames` is read: serverId -> display name, for the picker's groups. */
	let { data }: { data: { serverNames?: Record<string, string> } } = $props();

	// ── Subject in the link ───────────────────────────────────────────────────
	// The selected device is part of the URL, so the page survives a reload and
	// the link can be sent. It is the SHARED `device` key (urlState.ts's `trip`
	// slice), not a pulse-private one: the statistics hub, trip-replay and
	// route-analysis all select devices the same way, and a link copied from any
	// of them must open the same selection everywhere.
	const pulseUrl = urlSlice('trip');
	const linked = pulseUrl.read($page.url).device;
	// Until the device list has loaded, a link naming a device the user cannot
	// see must be dropped rather than sent to the API — the API would 403, and
	// the picker would offer a device whose data never arrives.
	let deviceChecked = false;

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics')!;
	let menuOpen = $state(false);
	if (browser) rememberStatsTool(TOOL.href);
	// Bottom-nav "Statistics" while already here = TOGGLE the tool sheet.
	$effect(() => {
		if (browser && $statsMenuRequest > 0) {
			menuOpen = !menuOpen;
			statsMenuRequest.set(0);
		}
	});

	// ── Data ─────────────────────────────────────────────────────────────────
	interface DayCell {
		day: string;
		distanceM: number;
		movingS: number;
		rows: number;
		/** Epoch ms of this cell's last fix, or null. */
		lastFixMs: number | null;
	}
	interface Trip {
		number: number;
		startedAt: number;
		endedAt: number;
		durationS: number;
		distanceM: number;
		maxKmh: number;
	}
	interface DeviceRow {
		key: string;
		deviceId: number;
		byDay: DayCell[];
		lastFixMs: number | null;
	}

	let loading = $state(true);
	let error = $state<string | null>(null);
	let days = $state<string[]>([]);
	let todayLabel = $state<string | null>(null);
	let rows = $state<DeviceRow[]>([]);
	/** device key -> { name, serverId, serverName } for the picker and the list. */
	let devices = $state(
		new Map<
			string,
			{ name: string; serverId: string; serverName: string; lastFixMs: number | null }
		>()
	);
	let selected = $state<string | null>(null);
	let todayTrips = $state<Trip[]>([]);
	/** Trip geometry for the map, keyed by the trip's start instant. */
	let tripRuns = $state(new Map<number, TripRun>());
	/** The trip the map highlights; null = show every trip. */
	let activeTrip = $state<number | null>(null);

	// The browser's zone, so "today" is the user's today. The server defaults to
	// its own but the page always sends this.
	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';

	/**
	 * Devices grouped under their server, the way /trip-replay groups them. A
	 * device_id is unique only within a server, so two servers can each have a
	 * "Phone": a flat list of names would show two identical options pointing at
	 * different data. The optgroup is what tells them apart.
	 */
	const deviceGroups = $derived.by(() => {
		const m = new Map<string, { label: string; devices: { key: string; name: string }[] }>();
		for (const [key, d] of devices) {
			const label = d.serverName || d.serverId;
			const list = m.get(label) ?? { label, devices: [] };
			list.devices.push({ key, name: d.name });
			m.set(label, list);
		}
		for (const g of m.values()) g.devices.sort((a, b) => a.name.localeCompare(b.name));
		return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
	});

	const selectedRow = $derived(rows.find((r) => r.key === selected) ?? null);

	/** Cells for one device, aligned to `days` (null where the day has no row). */
	function series(row: DeviceRow): (DayCell | null)[] {
		const byDay = new Map(row.byDay.map((c) => [c.day, c]));
		return days.map((d) => byDay.get(d) ?? null);
	}

	/** The selected device's daily distance, for the bar chart. */
	const chart = $derived(selectedRow ? series(selectedRow) : []);

	/**
	 * How many completed days the window actually spans — the WEEK, not the days
	 * the device happened to report on.
	 *
	 * Counting reported days instead made the tile read "3 / 3" for a device that
	 * moved on three of the last six days: the denominator silently shrank to the
	 * days that had data, so the figure always looked complete and answered
	 * nothing. "3 of 6" is the claim the user can actually check against a
	 * calendar; "3 / 3" is not.
	 */
	const windowDays = $derived(days.filter((d) => d !== todayLabel).length);

	/**
	 * How long since the device last reported, and whether that is recent enough
	 * for today's figure to mean anything.
	 *
	 * A device that has not reported since Tuesday renders today as 0.0 km, and
	 * "0.0 km" reads as "it did not move" rather than "we have heard nothing
	 * since Tuesday". Those are different claims, so the gap is surfaced rather
	 * than smoothed over: past a threshold the hero stops claiming a figure and
	 * reports the silence instead.
	 */
	const staleness = $derived.by(() => {
		const last = selectedRow?.lastFixMs ?? null;
		if (!last) return { lastMs: null, stale: true, ageH: Infinity };
		const ageH = (Date.now() - last) / 3_600_000;
		// Two days: past that, today's number is about the device being off, not
		// about the user's day. A device parked for a week still reports keepalive
		// beads, so real silence is unambiguous.
		return { lastMs: last, stale: ageH > 48, ageH };
	});

	const totals = $derived.by(() => {
		const cells = chart.filter((c): c is DayCell => c !== null);
		const closed = cells.filter((c) => c.day !== todayLabel);
		const movingToday = cells.find((c) => c.day === todayLabel)?.movingS ?? 0;
		const distToday = cells.find((c) => c.day === todayLabel)?.distanceM ?? 0;
		return {
			todayKm: distToday / 1000,
			todayMovingS: movingToday,
			weekKm: closed.reduce((a, c) => a + c.distanceM, 0) / 1000,
			daysActive: closed.filter((c) => c.distanceM > 0).length,
			weekMovingS: closed.reduce((a, c) => a + c.movingS, 0),
			peakKm: cells.reduce((a, c) => Math.max(a, c.distanceM), 0) / 1000
		};
	});

	/** True when no other device shares this one's name, so no server tag is needed. */
	function isNameUnique(key: string): boolean {
		const name = devices.get(key)?.name;
		if (!name) return true;
		let n = 0;
		for (const d of devices.values()) if (d.name === name) n++;
		return n < 2;
	}

	/**
	 * Per-device window figures for the list.
	 *
	 * Scoped to the devices the PICKER offers. /api/pulse is asked for every
	 * authorized device and still returns rows for the disabled ones, so without
	 * this filter the list showed a test device
	 * and an import device — the same two phantom devices behind the old
	 * id-1 collision bug — under names the dropdown refuses to show. The header
	 * counts the same set, so the two agree by construction.
	 *
	 * NO filter on activity, because these are devices that merely did not
	 * move this week: some devices hold many
	 * archived rows and are simply idle over a 7-day window. A version that
	 * filtered to devices with distance dropped most of them while the header still
	 * counted them all. Hiding them answers a question nobody asked ("which moved?",
	 * already answered by the list order) and destroys the one question this
	 * list is FOR: which device went quiet, and since when.
	 *
	 * So idle devices stay, ranked below the movers, and carry the fact that
	 * matters — when they were last heard — rather than a bare dash.
	 */
	const deviceTotals = $derived(
		rows
			// A device can be selected but absent from `rows` only if the grant
			// changed mid-session; the picker is the authority on what exists.
			.filter((r) => devices.has(r.key))
			.map((r) => {
				const byDay = new Map(r.byDay.map((c) => [c.day, c]));
				const km =
					days
						.filter((d) => d !== todayLabel)
						.reduce((a, d) => a + (byDay.get(d)?.distanceM ?? 0), 0) / 1000;
				const active = days.filter(
					(d) => d !== todayLabel && (byDay.get(d)?.distanceM ?? 0) > 0
				).length;
				return {
					key: r.key,
					name: devices.get(r.key)?.name ?? `Device ${r.deviceId}`,
					// Two servers can each have a "Phone". Suffix the server so the
					// rows are tellable apart, but only when the name is not already
					// unique — the common single-server case stays uncluttered.
					label: isNameUnique(r.key) ? '' : ` · ${devices.get(r.key)?.serverName ?? ''}`,
					km,
					active,
					/** Moved in the window, or not. Drives the section split. */
					live: km > 0 || active > 0,
					/**
					 * When this device was last heard, epoch ms. The WINDOW's last fix
					 * when it reported in the window, else the archive-wide one from
					 * km_devices.last_fixtime. A device that has not moved for a month
					 * has no in-window fix at all, so without the fallback its row
					 * could only say "no data" — true, and useless, when the one
					 * fact worth having is the date it stopped.
					 */
					lastFixMs: r.lastFixMs ?? devices.get(r.key)?.lastFixMs ?? null
				};
			})
			.sort(
				(a, b) =>
					// Movers first, then by distance, then by how recently they were
					// heard (an idle device's recency is its only ranking signal),
					// then by name so the order is stable between loads.
					Number(b.live) - Number(a.live) ||
					b.km - a.km ||
					(b.lastFixMs ?? 0) - (a.lastFixMs ?? 0) ||
					a.name.localeCompare(b.name)
			)
	);

	/** Devices that moved in the window, and those that did not. */
	const movers = $derived(deviceTotals.filter((d) => d.live));
	const quietDevices = $derived(deviceTotals.filter((d) => !d.live));

	onMount(async () => {
		try {
			// /api/devices returns exactly the devices this session may see — the
			// same set /api/pulse will scope to, so the picker cannot offer a
			// device whose data then comes back 403. Server display names come from
			// the layout payload, as on /trip-replay.
			const res = await fetch(`/api/devices`);
			const list: {
				serverId: string;
				id: number;
				name: string;
				disabled?: boolean;
				lastFixtime?: string | null;
			}[] = res.ok ? await res.json() : [];
			// A DISABLED device is off. Excluded here, once, so it cannot reach the
			// picker, the per-device list, or the default. (the test devices
			// are disabled, and one of them was the id-1 collision
			// behind a phantom-distance bug.)
			devices = new Map(
				list
					.filter((d) => !d.disabled)
					.map((d) => [
						deviceRefKey({ serverId: d.serverId, deviceId: d.id }),
						{
							name: d.name,
							serverId: d.serverId,
							serverName: data.serverNames?.[d.serverId] ?? d.serverId,
							// Archive-wide last fix, from km_devices.last_fixtime. A device
							// idle all week still has one; the window query cannot
							// supply it, and deriving it from km_pruned costs 1.14 s.
							lastFixMs: d.lastFixtime ? Date.parse(d.lastFixtime) : null
						}
					])
			);
		} catch {
			/* the API returns the ids; names are a nicety */
		}
		// A link naming a device this user cannot see is dropped, not sent: the
		// picker lists only authorized devices, so anything else would render a
		// select showing one device and a panel describing another.
		deviceChecked = true;
		if (linked && devices.has(linked)) selected = linked;
		await load();
	});

	/**
	 * The subject lives in the URL, so the link is shareable and survives reload.
	 *
	 * Writes `device` ONLY. `from`/`to` belong to the same slice but describe a
	 * loaded trip, which this page never has: a slice write replaces the keys it
	 * mentions and leaves the rest alone, so naming only `device` keeps a trip
	 * window another page put in the URL instead of erasing it on arrival.
	 */
	$effect(() => {
		if (!deviceChecked) return;
		pulseUrl.write({ device: selected });
	});

	async function load() {
		loading = true;
		error = null;
		try {
			const qs = new URLSearchParams({ tz, days: '7' });
			if (selected) qs.set('device', selected);
			const res = await fetch(`/api/pulse?${qs}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body = await res.json();
			days = body.days ?? [];
			todayLabel = body.today ?? null;
			rows = (body.devices ?? []).map((d: DeviceRow) => {
				// The API puts the last-fix instant on each day cell; the tile wants
				// the device's most recent fix across the whole window, which is
				// the max of them.
				const last = d.byDay.length
					? d.byDay.reduce((a, c) => Math.max(a, c.lastFixMs ?? 0), 0)
					: 0;
				return { ...d, lastFixMs: last > 0 ? last : null };
			});
			todayTrips = body.deviceTrips?.trips ?? [];
			// Default the selection so the chart is never blank on first paint.
			// Fires only when nothing valid is selected — a device named in the URL,
			// or one the user just picked, is kept.
			if (!selected || !rows.some((r) => r.key === selected)) {
				selected = defaultPulseDevice(ranked)?.key ?? null;
				// The response was scoped to the PREVIOUS selection (or to every
				// device), so it carries no trips for this one: ask again.
				if (selected) todayTrips = (await fetchTrips(selected)) ?? [];
			}
			// Geometry for the map. Previously this only happened on a device
			// CHANGE, so the first paint — a device named in the link, or the
			// default one — fetched trips but never fetched a track, and the map
			// stayed empty until you picked something else. Every path out of
			// load() ends here, so there is no branch that forgets.
			await loadTripRuns(todayTrips);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			loading = false;
		}
	}

	/**
	 * The device summary the default is chosen from, built once from the API
	 * response: age of the last report, today's distance, and the window total.
	 */
	const ranked = $derived(
		rows
			.filter((r) => r.byDay.length > 0)
			.map((r) => {
				const last = r.lastFixMs;
				const closed = r.byDay.filter((c) => c.day !== todayLabel);
				return {
					key: r.key,
					ageH: last === null ? Infinity : (Date.now() - last) / 3_600_000,
					daysActive: closed.filter((c) => c.distanceM > 0).length,
					windowDays: closed.length,
					km: closed.reduce((a, c) => a + c.distanceM, 0) / 1000
				};
			})
	);

	/** Trips for one device today; null on failure, so the caller keeps its list. */
	async function fetchTrips(key: string): Promise<Trip[] | null> {
		try {
			const qs = new URLSearchParams({ tz, days: '7', device: key });
			const res = await fetch(`/api/pulse?${qs}`);
			if (!res.ok) return null;
			const body = await res.json();
			return body.deviceTrips?.trips ?? [];
		} catch {
			return null;
		}
	}

	async function loadTrips() {
		todayTrips = (await fetchTrips(selected ?? '')) ?? [];
		void loadTripRuns(todayTrips);
	}

	function pickDevice(key: string) {
		selected = key;
		activeTrip = null;
		void loadTrips();
	}

	/** Geometry for the trips just loaded, via the existing LOD track endpoint. */
	async function loadTripRuns(trips: Trip[]) {
		if (!selected || trips.length === 0) {
			tripRuns = new Map();
			return;
		}
		const ref = parseRef(selected);
		if (!ref) {
			tripRuns = new Map();
			return;
		}
		// One fetch for the whole day, at an overview zoom, then split. A request
		// per trip would be N round-trips for the same rows the LOD query reads
		// in one pass; the split is free and reuses the same gap rule as the SQL.
		const from = new Date(trips[0].startedAt);
		const to = new Date(trips[trips.length - 1].endedAt);
		const qs = new URLSearchParams({
			server: ref.serverId,
			from: from.toISOString(),
			to: to.toISOString(),
			zoom: String(TILE_ZOOM)
		});
		let positions: TrackPoint[] = [];
		try {
			const res = await fetch(`/api/trip-replay/${ref.deviceId}?${qs}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			positions = (await res.json()).positions ?? [];
		} catch {
			// A map that cannot load leaves the list intact — it is the primary
			// view, so a geometry failure degrades rather than replaces it.
			tripRuns = new Map();
			return;
		}
		const m = new Map<number, TripRun>();
		for (const { trip, run } of runsForTrips(positions, trips)) m.set(trip.startedAt, run);
		tripRuns = m;
	}

	/**
	 * A trip's link into /trip-replay, using the `trip` slice that page already
	 * reads (?device, ?from, ?to — urlState.ts's URL_KEYS, the same three
	 * route-analysis writes). Building the query here rather than inventing a
	 * shape keeps the two pages agreeing on what "a trip" means as a link, and
	 * means a pulse trip opens the same window replay would have loaded itself.
	 *
	 * The window is the trip's own [start, end] — the run boundaries, not the
	 * 15-minute gap threshold, so a trip that was split by decimation opens
	 * slightly wider than the surviving run.
	 */
	function replayHref(t: Trip): string {
		const p = new URLSearchParams({
			device: selected ?? '',
			from: new Date(t.startedAt).toISOString(),
			to: new Date(t.endedAt).toISOString()
		});
		return `/trip-replay?${p}`;
	}

	// ── Formatting ───────────────────────────────────────────────────────────
	// Reused rather than rewritten: fmtDistance/fmtDuration are the app's
	// existing distance and duration formatters (route_eta.js, used by
	// RouteInfoPanel and RouteEtaOverlay), and ago() is the settings pages'
	// relative-time helper — the same silence reads the same way everywhere. A
	// second copy would drift from them and render one quantity two ways.
	function clockAt(ms: number): string {
		return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
	}
	/** "today 15:32" / "22 Sep 13:32" — the day matters once it is not today. */
	function when(ms: number): string {
		const at = new Date(ms);
		const sameDay = isoLocal(at) === (todayLabel ?? '');
		return sameDay
			? `today ${clockAt(ms)}`
			: `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${clockAt(ms)}`;
	}
	function isoLocal(at: Date): string {
		const p = (n: number) => String(n).padStart(2, '0');
		return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
	}
	function dayLabel(day: string): string {
		const d = new Date(`${day}T12:00:00`);
		return d.toLocaleDateString(undefined, { weekday: 'short' });
	}
	function longDay(day: string): string {
		return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
			weekday: 'long',
			day: 'numeric',
			month: 'long'
		});
	}

	/** Bar height as a percentage of the window peak, floored so a nonzero day shows. */
	function barPct(m: number, peak: number): number {
		if (m <= 0) return 0;
		return Math.max(3, Math.round((m / peak) * 100));
	}
	const peak = $derived(Math.max(1000, ...chart.filter((c) => c !== null).map((c) => c.distanceM)));

	// ── The day's tracks on a map ────────────────────────────────────────────
	/**
	 * Zoom for the day's geometry fetch.
	 *
	 * This was 9 (an overview), which is wrong: the LOD query answered a
	 * 13.5-hour window with 27 points, so a 22-minute trip arrived as 6 points
	 * and the split below could not tell a trip from a gap in the sampling. At 14
	 * the same window returns 577 points and every trip splits cleanly.
	 *
	 * A trip is a bounded, small window, so the fine tier is affordable here —
	 * the same reasoning pointRoute.ts records for loading one clicked trip.
	 * The endpoint still steps the tier down if a day exceeds its row cap, so a
	 * very long day degrades to coarser geometry rather than to a huge response.
	 */
	const TILE_ZOOM = 14;

	/** The parsed device key, or null when the selection is not a full key. */
	function parseRef(key: string): { serverId: string; deviceId: number } | null {
		const i = key.indexOf(':');
		if (i < 0) return null;
		return { serverId: key.slice(0, i), deviceId: Number(key.slice(i + 1)) };
	}

	/** Every trip's path, in trip order. One entry per trip that has geometry. */
	const drawnTrips = $derived(
		todayTrips
			.map((t) => ({ trip: t, run: tripRuns.get(t.startedAt) }))
			.filter((x) => x.run && x.run.points.length > 1)
	);

	/**
	 * deck.gl config for the tracks, reusing trackLineLayers (the app's shared
	 * casing+core path renderer) and buildTrackSegments (the shared gap-aware
	 * segment splitter). Each trip is its own PathLayer so one can be
	 * highlighted without restyling the rest; no per-segment colouring is needed
	 * here, so the layers are uniform rather than speed-coloured — the map's job
	 * here is shape, not speed, and a black core reads as "track" at any zoom.
	 */
	const tripLayers = $derived(
		drawnTrips.flatMap(({ trip, run }) => {
			const dim = activeTrip !== null && activeTrip !== trip.startedAt;
			const colour: [number, number, number, number] = dim ? [130, 130, 130, 90] : [0, 0, 0, 210];
			return trackLineLayers({
				idPrefix: `pulse-trip-${trip.startedAt}`,
				casingPath: run!.points.map((p) => [p.lng, p.lat]),
				segments: buildTrackSegments(run!.points),
				getColor: () => colour
			});
		})
	);

	/** Start/end dots per trip, so a very short trip is still visible as a mark. */
	const endpointLayers = $derived(
		drawnTrips.flatMap(({ trip, run }) => {
			const dim = activeTrip !== null && activeTrip !== trip.startedAt;
			const colour: [number, number, number, number] = dim
				? [130, 130, 130, 90]
				: speedColorKmh(trip.maxKmh);
			return [
				{
					type: 'ScatterplotLayer',
					id: `pulse-ends-${trip.startedAt}`,
					pickable: false,
					visible: true,
					data: [
						{ position: [run!.points[0].lng, run!.points[0].lat] },
						{
							position: [
								run!.points[run!.points.length - 1].lng,
								run!.points[run!.points.length - 1].lat
							]
						}
					],
					getPosition: (d: { position: [number, number] }) => d.position,
					getFillColor: colour,
					getRadius: 45,
					radiusUnits: 'meters',
					strokeColor: [255, 255, 255, 220],
					lineWidthMinPixels: 1
				}
			];
		})
	);

	/** Everything the map draws: the paths, then the dots on top. */
	const deckConfigs = $derived([...tripLayers, ...endpointLayers]);
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Pulse</title>
</svelte:head>

<StatsFrame current={TOOL.href} busy={loading} bind:menuOpen panel={pulsePanel} />

{#snippet pulsePanel()}
	<div class="pulse">
		<div class="status-row">
			{#if loading}
				<span class="spinner"></span><span class="status-text"
					>Reading the last {days.length || 7}
					days…</span
				>
			{:else if error}
				<span class="status-error">{error}</span>
			{:else}
				<!-- The count is the devices this session can see, and the span is
				     the labels the API actually returned — both derived, because
				     a hardcoded "7" here disagreed with the tiles' own window
				     whenever the API returned a shorter label list. -->
				<span class="status-text">
					{devices.size}
					{devices.size === 1 ? 'device' : 'devices'} · last {days.length} days · {tz}
				</span>
			{/if}
		</div>
		<!-- Subject: which device. Device is the only subject dimension the
		     schema has — there is no ownership relation, so there is no "yours". -->
		<label class="fld">
			<span>Device</span>
			<select
				class="select"
				value={selected ?? ''}
				onchange={(e) => pickDevice(e.currentTarget.value)}
			>
				<option value="" disabled>Select a device</option>
				{#each deviceGroups as g (g.label)}
					<optgroup label={g.label}>
						{#each g.devices as d (d.key)}
							<option value={d.key}>{d.name}</option>
						{/each}
					</optgroup>
				{/each}
			</select>
		</label>

		{#if !selected}
			<p class="hint">Pick a device to see its activity.</p>
		{:else}
			<!-- Today. Partial by construction: the day is not over, so the figures
			     are "so far" and are excluded from every average below.

			     A silent device reports its silence as a dash and a date, not as
			     prose: "no data for 4d · this device has not reported recently"
			     was a lead sentence explaining an absence before the page had said
			     anything. The last-fix date is the fact; it is already on the right
			     of the header, and the dash below says the rest. -->
			<div class="sub">today · {todayLabel ? longDay(todayLabel) : ''}</div>
			<div class="hero" class:quiet={staleness.stale}>
				<div class="hero-head">
					<span>distance travelled</span>
					{#if staleness.lastMs}
						<span>last fix {when(staleness.lastMs)}</span>
					{/if}
				</div>
				{#if staleness.stale}
					<div class="hero-number stale">—</div>
				{:else}
					<div class="hero-number">{fmtDistance(totals.todayKm * 1000)}</div>
					<div class="hero-sub">
						so far · {fmtDuration(totals.todayMovingS)} moving
					</div>
				{/if}
			</div>

			<div class="tiles">
				<div class="tile">
					<div class="t-label">distance</div>
					<div class="t-value">{fmtDistance(totals.weekKm * 1000)}</div>
					<div class="t-sub">last {windowDays} full days</div>
				</div>
				<div class="tile">
					<div class="t-label">days with movement</div>
					<div class="t-value">{totals.daysActive} / {windowDays}</div>
					<div class="t-sub">last {windowDays} full days</div>
				</div>
			</div>

			<div class="sub">daily distance · last {days.length} days</div>
			<div class="chart" role="img" aria-label="Daily distance for the last {days.length} days">
				<div class="bars">
					{#each chart as cell, i (days[i])}
						<div class="bar-group">
							<div
								class="bar"
								class:empty={!cell || cell.distanceM === 0}
								class:today={days[i] === todayLabel}
								style:height="{barPct(cell?.distanceM ?? 0, peak)}%"
								title="{days[i]}: {fmtDistance(cell?.distanceM ?? 0)}"
							></div>
						</div>
					{/each}
				</div>
				<div class="axis">
					{#each days as d (d)}
						<span class:today={d === todayLabel}>{dayLabel(d)}</span>
					{/each}
				</div>
			</div>

			<!-- The day's trips, on the map and as a list. The list alone hides
			     everything the numbers cannot say: a 5 km loop and a 5 km
			     motorway run look identical until you see their shape. -->
			<div class="sub">today's trips</div>
			{#if todayTrips.length === 0}
				<p class="hint">No trips yet today.</p>
			{:else}
				<TripMap tracks={drawnTrips.map((d) => d.run!.points)} layerConfigs={deckConfigs} />
				<div class="pr">
					{#each todayTrips as t (t.startedAt)}
						<div
							class="pr-row trip-row"
							class:on={activeTrip === t.startedAt}
							role="group"
							onmouseenter={() => (activeTrip = t.startedAt)}
							onmouseleave={() => (activeTrip = null)}
						>
							<a class="pr-name trip-link" href={replayHref(t)} title="Open in replay">
								<span class="pr-name">{clockAt(t.startedAt)}</span>
								<span class="pr-age">{fmtDuration(t.durationS)}</span>
								<span class="pr-rate">{fmtDistance(t.distanceM)}</span>
								<span class="material-icons go">chevron_right</span>
							</a>
						</div>
					{/each}
				</div>
			{/if}
		{/if}

		<!-- Every device the session can see, so the list and the header count
		     agree, split by whether it moved. Idle devices are not hidden: with
		     22 selectable and 6 movers, hiding the other 16 would hide the answer
		     to the only question this section exists for — which device went
		     quiet, and since when. Their row carries the last-fix date instead of
		     a distance, which is the fact an idle device actually has. -->
		{#if movers.length > 0}
			<div class="sub">
				{movers.length} moved · last {windowDays} full days
			</div>
			<div class="pr">
				{#each movers as d (d.key)}
					<div class="pr-row" class:active={d.key === selected}>
						<button class="pr-name as-btn" onclick={() => pickDevice(d.key)}>
							{d.name}{d.label}
						</button>
						<span class="pr-age" title="days with movement">{d.active}/{windowDays} d</span>
						<span class="pr-rate">{fmtDistance(d.km * 1000)}</span>
					</div>
				{/each}
			</div>
		{/if}

		{#if quietDevices.length > 0}
			<div class="sub">
				{quietDevices.length} idle
				<span class="sub-note">no movement in the last {windowDays} days</span>
			</div>
			<div class="pr scroll">
				{#each quietDevices as d (d.key)}
					<div class="pr-row idle" class:active={d.key === selected}>
						<button class="pr-name as-btn" onclick={() => pickDevice(d.key)}>
							{d.name}{d.label}
						</button>
						<!-- For an idle device the useful fact is when it was last
						     heard, not a distance it never covered. A device with
						     no rows at all in the window is a different case and
						     says so. -->
						<span class="pr-age" class:none={!d.lastFixMs}>
							{d.lastFixMs ? `last seen ${ago(new Date(d.lastFixMs).toISOString())}` : 'no data'}
						</span>
					</div>
				{/each}
			</div>
		{/if}
	</div>
{/snippet}

<style>
	.pulse {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px 20px;
	}
	.sub {
		color: #9e9e9e;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.5px;
		margin-top: 6px;
	}
	.hint {
		color: #888;
		font-size: 12.5px;
		margin: 4px 0;
	}
	.hero {
		background: #2a2a2a;
		border: 1px solid #2c5e38;
		border-radius: 6px;
		padding: 12px 14px;
	}
	/* A silent device: no green "measured" edge, and no big number to misread. */
	.hero.quiet {
		border-color: #444;
	}
	.hero-number.stale {
		color: #666;
	}
	.hero-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		color: #9e9e9e;
		font-size: 11px;
	}
	.hero-number {
		color: #fff;
		font-family: ui-monospace, Menlo, monospace;
		font-size: 34px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		line-height: 1.35;
	}
	.hero-sub {
		color: #9e9e9e;
		font-size: 11px;
	}
	.tiles {
		display: flex;
		gap: 10px;
	}
	.tile {
		background: #2a2a2a;
		border: 1px solid #444;
		border-radius: 6px;
		padding: 10px 12px;
		flex: 1;
		min-width: 0;
	}
	.t-label {
		color: #9e9e9e;
		font-size: 11px;
	}
	.t-value {
		color: #fff;
		font-size: 21px;
		font-weight: 600;
		white-space: nowrap;
	}
	.t-sub {
		color: #9e9e9e;
		font-size: 11px;
		margin-top: 3px;
	}
	.chart {
		background: #1e1e1e;
		padding: 6px 4px 0;
	}
	.bars {
		height: 88px;
		display: flex;
		align-items: end;
		gap: 7px;
		border-bottom: 1px solid #444;
	}
	.bar-group {
		flex: 1;
		height: 100%;
		display: flex;
		align-items: end;
	}
	.bar {
		width: 100%;
		max-width: 34px;
		margin: 0 auto;
		background: #3b82f6;
		min-height: 2px;
	}
	.bar.today {
		background: #5ea0ef;
	}
	.bar.empty {
		background: #555;
	}
	.axis {
		display: flex;
		gap: 7px;
		margin-top: 3px;
		color: #9e9e9e;
		font-size: 10px;
	}
	.axis span {
		flex: 1;
		text-align: center;
	}
	.axis span.today {
		color: #fff;
		font-weight: 600;
	}
	.pr {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	/* The device list is every device, so it can run long. Cap it and scroll,
	   rather than let one page push the trips off the bottom. */
	.pr.scroll {
		max-height: 320px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	/* An idle row carries no distance, so it is dimmed to sit behind the
	   movers without disappearing. */
	.pr-row.idle {
		background: #232323;
	}
	.pr-row.idle .pr-name {
		color: #bbb;
	}
	.pr-age.none {
		color: #777;
	}
	.sub-note {
		color: #777;
		font-weight: 400;
		margin-left: 6px;
	}
	.pr-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 7px 10px;
		background: #2a2a2a;
		border: 1px solid #444;
		border-radius: 6px;
		font-size: 12.5px;
	}
	.pr-row.active {
		border-color: #3b82f6;
	}
	/* A trip is a link into replay, so it reads as one. The row is the hover
	   target (it highlights the matching track), the anchor fills it. */
	.trip-row {
		padding: 0;
		overflow: hidden;
	}
	.trip-row.on {
		border-color: #3b82f6;
	}
	.trip-link {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		padding: 7px 10px;
		text-decoration: none;
		color: inherit;
	}
	.trip-link .go {
		font-size: 16px;
		color: #666;
	}
	.trip-link:hover .go {
		color: #3b82f6;
	}
	.pr-name {
		flex: 1;
		min-width: 0;
		color: #eee;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: left;
	}
	.as-btn {
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		cursor: pointer;
	}
	.as-btn:hover {
		color: #fff;
		text-decoration: underline;
	}
	.pr-age {
		color: #9e9e9e;
		font-size: 11.5px;
	}
	.pr-rate {
		color: #fff;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: #aaa;
	}
	.spinner {
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid #555;
		border-top-color: #4a90e2;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	:global(.status-error) {
		color: #f87171;
	}
</style>
