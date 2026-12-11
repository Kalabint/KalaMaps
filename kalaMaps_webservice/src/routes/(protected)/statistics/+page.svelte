<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import StatsFrame from '$lib/components/stats/StatsFrame.svelte';
	import PulseChart from '$lib/components/stats/PulseChart.svelte';
	import VehiclePanel from '$lib/components/stats/VehiclePanel.svelte';
	import { STATS_TOOLS, rememberStatsTool, statsMenuRequest } from '$lib/components/stats/tools';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { LiveData } from '$lib/stores/shared';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { liveSeries, mergeSeries, type LiveFix } from '$lib/utils/pulseLive';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { ago } from '$lib/utils/settingsPage';
	import { urlSlice } from '$lib/utils/urlState';
	import { defaultPulseDevice, fleetFigures } from '$lib/utils/pulseWindow';
	import { clockAt, dayLabel, longDay, whenLabel } from '$lib/utils/dateLabels';
	import { SPEED_BANDS, speedBandColor } from '$lib/utils/speedBands';
	import {
		cumAt,
		dayCurves,
		fmtKm,
		localMidnight,
		medianCurve,
		movingStreak
	} from '$lib/utils/pulseCurves';

	let {
		data
	}: {
		data: {
			serverNames?: Record<string, string>;
			user?: { prefs?: { mainDevice?: string | null } };
		};
	} = $props();

	const pulseUrl = urlSlice('trip');
	const linked = pulseUrl.read($page.url).device;
	// State: the URL effect below has to run again once it turns true.
	let deviceChecked = $state(false);

	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics')!;
	let menuOpen = $state(false);
	if (browser) rememberStatsTool(TOOL.href);
	$effect(() => {
		if (browser && $statsMenuRequest > 0) {
			menuOpen = !menuOpen;
			statsMenuRequest.set(0);
		}
	});

	let insetLeft = $state(0);
	let insetBottom = $state(0);

	interface DayCell {
		day: string;
		distanceM: number;
		movingS: number;
		rows: number;
		trips: number;
		lastFixMs: number | null;
	}
	interface Trip {
		day: string;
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
	interface RoutineScore {
		score: number | null;
		hoursW: number;
		hoursB: number;
		usualHours: number;
	}
	interface Routine {
		routine: RoutineScore & {
			range: { min: number; median: number; max: number; n: number } | null;
		};
		blocks: (RoutineScore & { from: number; to: number; possible: number })[];
		trips: {
			countW: number;
			usualPerWeek: number | null;
			medianKmW: number | null;
			medianKmB: number | null;
			binsW: number[];
			binsB: number[] | null;
		};
		ends: { known: number; endsKnown: number; tripsW: number; top: number[] } | null;
		thin: boolean;
		places: { size: number; visited: number; top: number[] } | null;
	}
	interface Detail {
		trips: Trip[];
		series: [number, number][];
		/** [epoch ms, lon, lat, km/h] from the last pruned row on; null when it failed. */
		tail?: [number, number, number, number][] | null;
		/** null when that query failed: the card is left out. */
		speedBands: { label: string; seconds: number }[] | null;
		cellDiscovery: {
			newToday: number;
			newThisWeek: number;
			newLastWeek: number;
			totalEver: number;
		} | null;
	}

	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	const RANGES = [7, 14, 30];

	// A link that names a device opens it; otherwise the fleet, to pick from by activity.
	let tab = $state<'personal' | 'general'>(linked ? 'personal' : 'general');
	let range = $state(7);
	let devices = $state(
		new Map<
			string,
			{ name: string; serverId: string; serverName: string; lastFixMs: number | null }
		>()
	);
	let selected = $state<string | null>(null);
	let mainDevice = $state<string | null>(null);

	let fleetLoading = $state(true);
	let fleetError = $state<string | null>(null);
	let fleetDays = $state<string[]>([]);
	let todayLabel = $state<string | null>(null);
	let fleet = $state<DeviceRow[]>([]);

	let devLoading = $state(false);
	let devError = $state<string | null>(null);
	let devDays = $state<string[]>([]);
	let devRow = $state<DeviceRow | null>(null);
	let detail = $state<Detail | null>(null);
	/** Its own request: the 63-day trip query must not hold up the other cards. */
	let routine = $state<Routine | null>(null);
	let day = $state<string | null>(null);
	let hoverTrip = $state<Trip | null>(null);
	let nowMs = $state(Date.now());

	function lastFixOf(byDay: DayCell[]): number | null {
		const last = byDay.reduce((a, c) => Math.max(a, c.lastFixMs ?? 0), 0);
		return last > 0 ? last : null;
	}

	async function fetchPulse(days: number, device?: string) {
		const qs = new URLSearchParams({ tz, days: String(days) });
		if (device) qs.set('device', device);
		const res = await fetch(`/api/pulse?${qs}`);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return res.json();
	}

	async function loadFleet() {
		fleetLoading = true;
		fleetError = null;
		try {
			const body = await fetchPulse(7);
			fleetDays = body.days ?? [];
			todayLabel = body.today ?? null;
			fleet = (body.devices ?? []).map((d: DeviceRow) => ({
				...d,
				lastFixMs: lastFixOf(d.byDay)
			}));
		} catch (e) {
			fleetError = e instanceof Error ? e.message : String(e);
		} finally {
			fleetLoading = false;
		}
	}

	let devReq = 0;
	// Keyed on the device alone: a range change reloads the detail, not this.
	let routineReq = 0;
	let routineKey: string | null = null;
	async function loadRoutine(key: string) {
		if (routineKey === key) return;
		routineKey = key;
		routine = null;
		const req = ++routineReq;
		try {
			const res = await fetch(`/api/pulse/routine?${new URLSearchParams({ tz, device: key })}`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const body = (await res.json()) as Routine;
			if (req === routineReq) routine = body;
		} catch {
			// The five cards stay hidden; a later load may retry.
			if (req === routineReq) routineKey = null;
		}
	}
	async function loadDevice() {
		const key = selected;
		if (!key) return;
		const req = ++devReq;
		devLoading = true;
		liveFixes = [];
		devError = null;
		void loadRoutine(key);
		try {
			const body = await fetchPulse(range, key);
			if (req !== devReq) return;
			devDays = body.days ?? [];
			todayLabel = body.today ?? todayLabel;
			const row = (body.devices ?? [])[0] as DeviceRow | undefined;
			devRow = row ? { ...row, lastFixMs: lastFixOf(row.byDay) } : null;
			detail = body.detail ?? null;
			liveFixes = (detail?.tail ?? []).map(([t, lon, lat, kmh]) => ({ t, lon, lat, kmh }));
			nowMs = Date.now();
			if (!day || !devDays.includes(day)) day = todayLabel;
		} catch (e) {
			if (req === devReq) devError = e instanceof Error ? e.message : String(e);
		} finally {
			if (req === devReq) devLoading = false;
		}
	}

	onMount(async () => {
		openTRCWebSocket();
		try {
			const res = await fetch('/api/devices');
			const list: {
				serverId: string;
				id: number;
				name: string;
				disabled?: boolean;
				lastFixtime?: string | null;
			}[] = res.ok ? await res.json() : [];
			devices = new Map(
				list
					.filter((d) => !d.disabled)
					.map((d) => [
						deviceRefKey({ serverId: d.serverId, deviceId: d.id }),
						{
							name: d.name,
							serverId: d.serverId,
							serverName: data.serverNames?.[d.serverId] ?? d.serverId,
							lastFixMs: d.lastFixtime ? Date.parse(d.lastFixtime) : null
						}
					])
			);
		} catch {
			/* ids still arrive from /api/pulse */
		}
		deviceChecked = true;
		mainDevice = data.user?.prefs?.mainDevice ?? null;
		if (linked && devices.has(linked)) selected = linked;
		else if (mainDevice && devices.has(mainDevice)) selected = mainDevice;
		const fleetP = loadFleet();
		if (selected) void loadDevice();
		await fleetP;
		if (!selected) {
			selected = defaultPulseDevice(ranked)?.key ?? null;
			void loadDevice();
		}
	});

	$effect(() => {
		if (!deviceChecked) return;
		pulseUrl.write({ device: selected });
	});

	const ranked = $derived(
		fleet
			.filter((r) => r.byDay.length > 0 && devices.has(r.key))
			.map((r) => {
				const closed = r.byDay.filter((c) => c.day !== todayLabel);
				return {
					key: r.key,
					ageH: r.lastFixMs === null ? Infinity : (Date.now() - r.lastFixMs) / 3_600_000,
					daysActive: closed.filter((c) => c.distanceM > 0).length,
					windowDays: closed.length,
					km: closed.reduce((a, c) => a + c.distanceM, 0) / 1000
				};
			})
	);

	function pickDevice(key: string) {
		selected = key;
		tab = 'personal';
		day = todayLabel;
		detail = null;
		devRow = null;
		void loadDevice();
	}

	function setRange(n: number) {
		if (n === range) return;
		range = n;
		void loadDevice();
	}

	async function toggleMain() {
		const next = mainDevice === selected ? null : selected;
		const res = await fetch('/api/user/prefs', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ mainDevice: next })
		});
		if (res.ok) mainDevice = next;
	}

	/** Per server, the most recently active device first. */
	const deviceGroups = $derived.by(() => {
		const m = new Map<
			string,
			{ label: string; devices: { key: string; name: string; lastFixMs: number | null }[] }
		>();
		for (const [key, d] of devices) {
			const label = d.serverName || d.serverId;
			const g = m.get(label) ?? { label, devices: [] };
			g.devices.push({ key, name: d.name, lastFixMs: d.lastFixMs });
			m.set(label, g);
		}
		for (const g of m.values()) g.devices.sort((a, b) => (b.lastFixMs ?? 0) - (a.lastFixMs ?? 0));
		return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
	});

	/** The select's options in display order, for the < > steppers. */
	const deviceOrder = $derived(deviceGroups.flatMap((g) => g.devices.map((d) => d.key)));
	const selIdx = $derived(selected ? deviceOrder.indexOf(selected) : -1);

	// ── Device tab ──────────────────────────────────────────────────────────
	const cells = $derived.by(() => {
		const by = new Map((devRow?.byDay ?? []).map((c) => [c.day, c]));
		return devDays.map((d) => by.get(d) ?? null);
	});
	const selDay = $derived(day ?? todayLabel ?? '');
	const selCell = $derived(cells[devDays.indexOf(selDay)] ?? null);
	const isToday = $derived(selDay === todayLabel);
	const dayTrips = $derived((detail?.trips ?? []).filter((t) => t.day === selDay));

	// Live: the tail from the last pruned row, then every relay fix for the
	// selected device. LiveData is keyed by deviceRefKey, so the selected
	// (server, device) reads its own entry.
	let liveFixes = $state<LiveFix[]>([]);
	$effect(() => {
		const ref = selected ? parseDeviceRefKey(selected) : null;
		const p = ref ? $LiveData.positions?.[deviceRefKey(ref)] : undefined;
		const t = p?.fixTime ? Date.parse(p.fixTime) : NaN;
		if (!p || !Number.isFinite(t) || devLoading) return;
		const last = untrack(() => liveFixes[liveFixes.length - 1]?.t ?? devRow?.lastFixMs ?? 0);
		if (t <= last) return;
		liveFixes.push({
			t,
			lon: p.longitude,
			lat: p.latitude,
			kmh: (p.speed ?? 0) * KNOTS_TO_KMH
		});
		nowMs = Date.now();
	});
	const liveExtra = $derived(liveSeries(liveFixes));
	const series = $derived(mergeSeries(detail?.series ?? [], liveExtra));
	const liveTodayM = $derived(
		todayLabel
			? liveExtra.reduce((a, [t, m]) => (t >= localMidnight(todayLabel!) ? a + m : a), 0)
			: 0
	);

	const curves = $derived(dayCurves(devDays, series, todayLabel ? nowMs : null));
	const selCurve = $derived(curves.get(selDay) ?? []);
	const otherCurves = $derived(
		devDays.filter((d) => d !== selDay && d !== todayLabel).map((d) => curves.get(d) ?? [])
	);
	const typical = $derived(otherCurves.length >= 2 ? medianCurve(otherCurves) : []);

	/** km vs the other days' median at the same time of day; at 24:00 for a past day. */
	const vsTypical = $derived.by(() => {
		if (!typical.length || !selCurve.length) return null;
		const h = isToday ? (nowMs - localMidnight(selDay)) / 3_600_000 : 24;
		return { delta: cumAt(selCurve, h) - cumAt(typical, h), typ: cumAt(typical, h) };
	});

	const lastFix = $derived(
		Math.max(
			devRow?.lastFixMs ?? devices.get(selected ?? '')?.lastFixMs ?? 0,
			liveFixes[liveFixes.length - 1]?.t ?? 0
		) || null
	);
	const stale = $derived(isToday && (lastFix ?? 0) < nowMs - 48 * 3_600_000);

	const closedCells = $derived(
		devDays.map((d, i) => ({ d, c: cells[i] })).filter((x) => x.d !== todayLabel)
	);
	const rangeTotals = $derived({
		km: closedCells.reduce((a, x) => a + (x.c?.distanceM ?? 0), 0) / 1000,
		active: closedCells.filter((x) => (x.c?.distanceM ?? 0) > 0).length,
		days: closedCells.length,
		trips: closedCells.reduce((a, x) => a + (x.c?.trips ?? 0), 0),
		movingS: closedCells.reduce((a, x) => a + (x.c?.movingS ?? 0), 0)
	});
	const streak = $derived(movingStreak(cells.map((c) => c?.distanceM ?? 0)));
	const peakM = $derived(Math.max(1000, ...cells.map((c) => c?.distanceM ?? 0)));
	const dayTripMax = $derived(Math.max(1, ...dayTrips.map((t) => t.distanceM)));

	const records = $derived.by(() => {
		const trips = detail?.trips ?? [];
		let longest: Trip | null = null;
		let fastest: Trip | null = null;
		for (const t of trips) {
			if (!longest || t.distanceM > longest.distanceM) longest = t;
			if (!fastest || t.maxKmh > fastest.maxKmh) fastest = t;
		}
		let busiest: { day: string; m: number } | null = null;
		for (let i = 0; i < devDays.length; i++) {
			const m = cells[i]?.distanceM ?? 0;
			if (m > 0 && (!busiest || m > busiest.m)) busiest = { day: devDays[i], m };
		}
		return { longest, fastest, busiest };
	});

	const LENGTH_LABELS = ['<1', '1–3', '3–10', '10–30', '30–100', '100+'];
	const pct = (x: number) => `${Math.round(x * 100)}%`;
	const kmText = (x: number | null) => (x === null ? '—' : `${x.toFixed(1)} km`);

	const bandTotal = $derived((detail?.speedBands ?? []).reduce((a, b) => a + b.seconds, 0));
	function bandCss(label: string): string {
		const band = SPEED_BANDS.find((b) => b.label === label);
		if (!band) return '#3b82f6';
		const [r, g, b] = speedBandColor(band);
		return `rgb(${r}, ${g}, ${b})`;
	}

	function replayHref(from: number, to: number): string {
		const p = new URLSearchParams({
			device: selected ?? '',
			from: new Date(from).toISOString(),
			to: new Date(to).toISOString()
		});
		return `/trip-replay?${p}`;
	}
	const dayReplay = $derived(
		dayTrips.length
			? replayHref(dayTrips[0].startedAt, dayTrips[dayTrips.length - 1].endedAt)
			: null
	);

	// ── All devices tab ─────────────────────────────────────────────────────
	const fleetRows = $derived.by(() => {
		const nameCount = new Map<string, number>();
		for (const d of devices.values()) nameCount.set(d.name, (nameCount.get(d.name) ?? 0) + 1);
		const lastFix = new Map(fleet.map((r) => [r.key, r.lastFixMs]));
		return fleetFigures(fleet, fleetDays, todayLabel, new Set(devices.keys()))
			.map((f) => {
				const d = devices.get(f.key)!;
				return {
					...f,
					name: d.name,
					server: (nameCount.get(d.name) ?? 0) > 1 ? d.serverName : '',
					sparkMax: Math.max(1, ...f.spark),
					live: f.km > 0,
					lastFixMs: lastFix.get(f.key) ?? d.lastFixMs
				};
			})
			.sort(
				(a, b) =>
					Number(b.live) - Number(a.live) ||
					b.todayKm - a.todayKm ||
					b.km - a.km ||
					(b.lastFixMs ?? 0) - (a.lastFixMs ?? 0) ||
					a.name.localeCompare(b.name)
			);
	});
	const movers = $derived(fleetRows.filter((d) => d.live));
	const idle = $derived(fleetRows.filter((d) => !d.live));
	const fleetSum = $derived({
		km: fleetRows.reduce((a, d) => a + d.todayKm, 0),
		moving: fleetRows.filter((d) => d.todayKm > 0).length,
		weekKm: fleetRows.reduce((a, d) => a + d.km, 0)
	});
	const busy = $derived(tab === 'personal' ? devLoading : fleetLoading);
	const err = $derived(tab === 'personal' ? devError : fleetError);
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Pulse</title>
</svelte:head>

<StatsFrame current={TOOL.href} bind:menuOpen bind:insetLeft bind:insetBottom />

<main class="pulse km-scroll" style:left="{insetLeft}px" style:bottom="{insetBottom}px">
	<div class="wrap">
		<header class="top">
			<div class="seg" role="tablist">
				<button
					role="tab"
					class:on={tab === 'personal'}
					aria-selected={tab === 'personal'}
					onclick={() => (tab = 'personal')}>Device</button
				>
				<button
					role="tab"
					class:on={tab === 'general'}
					aria-selected={tab === 'general'}
					onclick={() => (tab = 'general')}>All devices</button
				>
			</div>
			{#if tab === 'personal'}
				<div class="seg" role="group" aria-label="Range">
					{#each RANGES as n (n)}
						<button class:on={range === n} onclick={() => setRange(n)}>{n} d</button>
					{/each}
				</div>
				<div class="device-picker">
					<div class="seg step">
						<button
							aria-label="Previous device"
							title="Previous device"
							disabled={selIdx < 1}
							onclick={() => pickDevice(deviceOrder[selIdx - 1])}
							><span class="material-icons">chevron_left</span></button
						>
					</div>
					<select
						value={selected ?? ''}
						onchange={(e) => pickDevice(e.currentTarget.value)}
						aria-label="Device"
					>
						<option value="" disabled>Select a device</option>
						{#each deviceGroups as g (g.label)}
							<optgroup label={g.label}>
								{#each g.devices as d (d.key)}
									<option value={d.key}
										>{d.key === mainDevice ? '★ ' : ''}{d.name} · {d.lastFixMs === null
											? 'no fix'
											: ago(new Date(d.lastFixMs).toISOString())}</option
									>
								{/each}
							</optgroup>
						{/each}
					</select>
					<div class="seg step">
						<button
							aria-label="Next device"
							title="Next device"
							disabled={selIdx < 0 || selIdx >= deviceOrder.length - 1}
							onclick={() => pickDevice(deviceOrder[selIdx + 1])}
							><span class="material-icons">chevron_right</span></button
						>
					</div>
					{#if selected}
						<button
							class="star"
							class:on={mainDevice === selected}
							title={mainDevice === selected
								? 'Main device: Pulse opens on it. Click to unset.'
								: 'Make this your main device: Pulse opens on it'}
							onclick={toggleMain}
						>
							<span class="material-icons">{mainDevice === selected ? 'star' : 'star_border'}</span>
						</button>
					{/if}
				</div>
			{/if}
			<div class="status">
				{#if busy}
					<span class="spinner"></span>
				{:else if err}
					<span class="err">{err}</span>
				{/if}
			</div>
		</header>

		{#if tab === 'personal'}
			{#if !selected}
				<p class="hint wide">
					{fleetLoading
						? 'Reading your devices…'
						: 'No device reported in the last 24 h. Pick one above.'}
				</p>
			{:else}
				<section class="card hero wide">
					<div class="hero-top">
						<div>
							<div class="eyebrow">
								{isToday ? 'today' : longDay(selDay)}
								{#if lastFix}· last fix {whenLabel(lastFix, todayLabel)}{/if}
							</div>
							{#if stale || (!selCell && !(isToday && liveTodayM > 0))}
								<!-- No rows that day, or the read failed (the header names it): no figure, not 0. -->
								<div class="big quiet">–</div>
							{:else}
								<div class="big">
									{fmtKm(((selCell?.distanceM ?? 0) + (isToday ? liveTodayM : 0)) / 1000)}<span
										class="unit">km</span
									>
								</div>
								{#if vsTypical}
									<div
										class="delta"
										class:up={vsTypical.delta > 0.05}
										class:down={vsTypical.delta < -0.05}
									>
										{vsTypical.delta >= 0 ? '▲' : '▼'}
										{fmtKm(Math.abs(vsTypical.delta))} km vs typical
										{isToday ? `by ${clockAt(nowMs)}` : 'day'}
										<span class="muted">({fmtKm(vsTypical.typ)} km)</span>
									</div>
								{/if}
							{/if}
						</div>
						<div class="hero-tiles">
							<div class="mini">
								<span>moving</span><b>{selCell ? fmtDuration(selCell.movingS) : '–'}</b>
							</div>
							<div class="mini"><span>trips</span><b>{detail ? dayTrips.length : '–'}</b></div>
							<div class="mini">
								<span>top speed</span><b
									>{dayTrips.length ? Math.max(...dayTrips.map((t) => t.maxKmh)) : '–'}
									{#if dayTrips.length}<small>km/h</small>{/if}</b
								>
							</div>
							{#if isToday && detail?.cellDiscovery}
								<div class="mini accent">
									<span>new cells</span><b>{detail.cellDiscovery.newToday}</b>
								</div>
							{/if}
						</div>
					</div>
					{#if detail}
						<PulseChart
							curve={selCurve}
							others={otherCurves}
							dayStartMs={localMidnight(selDay)}
							tripEnds={dayTrips.map((t) => t.endedAt)}
							live={isToday && !stale}
							highlight={hoverTrip}
						/>
					{:else}
						<div class="chart-ph"></div>
					{/if}
				</section>

				{#if devDays.length}
					<VehiclePanel
						device={selected}
						from={devDays[0]}
						to={devDays[devDays.length - 1]}
						today={todayLabel}
					/>
				{/if}

				<section class="card wide" aria-label="Distance per day">
					<div class="card-head">
						<h3>km per day</h3>
						<span class="muted">pick a day</span>
					</div>
					<div class="bars" style:--n={devDays.length}>
						{#each devDays as d, i (d)}
							{@const m = cells[i]?.distanceM ?? 0}
							<button
								class="bar-col"
								class:sel={d === selDay}
								class:today={d === todayLabel}
								onclick={() => (day = d)}
								title="{longDay(d)}: {fmtDistance(m)}"
							>
								<span class="bar-km">{m > 0 ? fmtKm(m / 1000) : ''}</span>
								<span class="bar-track">
									<span class="bar" style:height="{m > 0 ? Math.max(4, (m / peakM) * 100) : 0}%"
									></span>
								</span>
								<span class="bar-day">{devDays.length > 14 ? Number(d.slice(8)) : dayLabel(d)}</span
								>
							</button>
						{/each}
					</div>
				</section>

				<section class="card trips">
					<div class="card-head">
						<h3>{isToday ? 'today' : longDay(selDay)} · trips</h3>
						{#if dayReplay}
							<a class="act" href={dayReplay}
								><span class="material-icons">play_circle</span>Replay the day</a
							>
						{/if}
					</div>
					{#if dayTrips.length === 0}
						<p class="hint">{detail ? 'No trips on this day.' : ''}</p>
					{:else}
						<div class="list">
							{#each dayTrips as t (t.startedAt)}
								<a
									class="row trip"
									href={replayHref(t.startedAt, t.endedAt)}
									title="Open in replay"
									onpointerenter={() => (hoverTrip = t)}
									onpointerleave={() => (hoverTrip = null)}
								>
									<span class="when">{clockAt(t.startedAt)}–{clockAt(t.endedAt)}</span>
									<span class="meter"
										><i style:width="{Math.max(4, (t.distanceM / dayTripMax) * 100)}%"></i></span
									>
									<span class="dur">{fmtDuration(t.durationS)}</span>
									<span class="km">{fmtDistance(t.distanceM)}</span>
									<span class="kmh">{t.maxKmh} km/h</span>
									<span class="material-icons go">play_arrow</span>
								</a>
							{/each}
						</div>
					{/if}
				</section>

				<aside class="side">
					<section class="card">
						<div class="card-head"><h3>last {rangeTotals.days} full days</h3></div>
						<div class="grid2">
							<div class="stat"><span>distance</span><b>{fmtKm(rangeTotals.km)} km</b></div>
							<div class="stat">
								<span>days moving</span><b>{rangeTotals.active} / {rangeTotals.days}</b>
							</div>
							<div class="stat"><span>trips</span><b>{rangeTotals.trips}</b></div>
							<div class="stat"><span>moving</span><b>{fmtDuration(rangeTotals.movingS)}</b></div>
							<div class="stat">
								<span>per active day</span><b
									>{fmtKm(rangeTotals.active ? rangeTotals.km / rangeTotals.active : 0)} km</b
								>
							</div>
							<div class="stat streak" class:hot={streak >= 3}>
								<span>streak</span><b
									><span class="material-icons">local_fire_department</span>{streak}
									{streak === 1 ? 'day' : 'days'}</b
								>
							</div>
						</div>
					</section>

					{#if records.longest || records.busiest}
						<section class="card">
							<div class="card-head"><h3>records · {range} d</h3></div>
							<div class="list">
								{#if records.busiest}
									{@const b = records.busiest}
									<button class="row rec" onclick={() => (day = b.day)}>
										<span class="material-icons">calendar_today</span>
										<span class="rl">busiest day<small>{longDay(b.day)}</small></span>
										<b>{fmtDistance(b.m)}</b>
									</button>
								{/if}
								{#if records.longest}
									{@const t = records.longest}
									<a class="row rec" href={replayHref(t.startedAt, t.endedAt)}>
										<span class="material-icons">straighten</span>
										<span class="rl"
											>longest trip<small>{dayLabel(t.day)} {clockAt(t.startedAt)}</small></span
										>
										<b>{fmtDistance(t.distanceM)}</b>
									</a>
								{/if}
								{#if records.fastest}
									{@const t = records.fastest}
									<a class="row rec" href={replayHref(t.startedAt, t.endedAt)}>
										<span class="material-icons">speed</span>
										<span class="rl"
											>top speed<small>{dayLabel(t.day)} {clockAt(t.startedAt)}</small></span
										>
										<b>{t.maxKmh} km/h</b>
									</a>
								{/if}
							</div>
						</section>
					{/if}

					{#if detail && bandTotal > 0}
						<section class="card">
							<div class="card-head"><h3>time at speed · km/h</h3></div>
							<div class="bandbar">
								{#each detail.speedBands ?? [] as b (b.label)}
									{#if b.seconds > 0}
										<div
											style:width="{(b.seconds / bandTotal) * 100}%"
											style:background={bandCss(b.label)}
											title="{b.label} km/h: {fmtDuration(b.seconds)}"
										></div>
									{/if}
								{/each}
							</div>
							<div class="legend">
								{#each detail.speedBands ?? [] as b (b.label)}
									<span
										><i style:background={bandCss(b.label)}></i>{b.label}
										<small>{Math.round((b.seconds / bandTotal) * 100)}%</small></span
									>
								{/each}
							</div>
						</section>
					{/if}

					{#if detail?.cellDiscovery}
						{@const cd = detail.cellDiscovery}
						<section class="card explore">
							<div class="card-head">
								<h3>explored · 7 d</h3>
								<span class="muted">{cd.totalEver.toLocaleString()} cells ever</span>
							</div>
							<div class="explore-row">
								<b>{cd.newThisWeek}</b>
								<span>new cells</span>
								<span
									class="cmp"
									class:up={cd.newThisWeek > cd.newLastWeek}
									class:down={cd.newThisWeek < cd.newLastWeek}
								>
									{cd.newThisWeek > cd.newLastWeek
										? '▲'
										: cd.newThisWeek < cd.newLastWeek
											? '▼'
											: '='}
									{cd.newLastWeek} the week before
								</span>
							</div>
						</section>
					{/if}

					{#if routine}
						{@const rt = routine}
						<section class="card">
							<div class="card-head">
								<h3>routine · 7 d</h3>
								<span class="muted">{rt.routine.hoursW} h logged</span>
							</div>
							<div class="explore-row">
								{#if rt.routine.score !== null}
									<b>{pct(rt.routine.score)}</b>
									{#if rt.routine.range}
										<span class="cmp">
											usual {pct(rt.routine.range.min)}–{pct(rt.routine.range.max)}, median {pct(
												rt.routine.range.median
											)}
										</span>
									{/if}
								{:else}
									<b>—</b><span class="cmp">few hours logged</span>
								{/if}
							</div>
						</section>
						<section class="card">
							<div class="card-head"><h3>by time of day</h3></div>
							<div class="kv">
								{#each rt.blocks as b (b.from)}
									<span>{b.from}–{b.to}</span>
									<b>{b.score === null ? '—' : pct(b.score)}</b>
									<small>{b.score === null ? 'few hours' : `${b.hoursW}/${b.possible} h`}</small>
								{/each}
							</div>
						</section>
						<section class="card">
							<div class="card-head">
								<h3>trips vs usual</h3>
								<span class="muted">per week</span>
							</div>
							<div class="explore-row">
								<b>{rt.trips.countW}</b>
								{#if rt.trips.usualPerWeek !== null}
									<span class="cmp">{rt.trips.usualPerWeek.toFixed(1)} usual</span>
								{:else}
									<span class="cmp">no usual yet</span>
								{/if}
							</div>
							<div class="kv two">
								<span>median</span>
								<b
									>{kmText(rt.trips.medianKmW)}
									{#if rt.trips.binsB}<small>vs {kmText(rt.trips.medianKmB)}</small>{/if}</b
								>
							</div>
							<div class="kv bins">
								<span></span>
								<b class="hd">7 d</b>
								{#if rt.trips.binsB}<small>usual / wk</small>{/if}
								{#each LENGTH_LABELS as l, i (l)}
									<span>{l} km</span>
									<b>{rt.trips.binsW[i]}</b>
									{#if rt.trips.binsB}<small>{rt.trips.binsB[i].toFixed(1)}</small>{/if}
								{/each}
							</div>
						</section>
						<section class="card">
							<div class="card-head">
								<h3>trip ends</h3>
								{#if rt.ends}<span class="muted">{rt.ends.known} known places</span>{/if}
							</div>
							{#if rt.ends}
								<div class="explore-row">
									<b>{rt.ends.endsKnown} / {rt.ends.tripsW}</b>
									<span class="cmp">ended at a known place</span>
								</div>
								{#if rt.ends.top.length}
									<div class="kv two">
										<span>top places · ends per place</span><b>{rt.ends.top.join(' · ')}</b>
									</div>
								{/if}
							{:else}
								<div class="explore-row">
									<b>—</b><span class="cmp">no usual places yet</span>
								</div>
							{/if}
						</section>
						{#if rt.places}
							<section class="card">
								<div class="card-head">
									<h3>usual places</h3>
									<span class="muted">90% of the time</span>
								</div>
								<div class="explore-row">
									<b>{rt.places.visited} / {rt.places.size}</b>
									<span class="cmp">visited</span>
								</div>
								<div class="kv two">
									<span>top two</span><b>{rt.places.top.map(pct).join(' · ')}</b>
								</div>
							</section>
						{/if}
					{/if}
				</aside>
			{/if}
		{:else}
			<section class="card wide fleet-sum">
				<div class="stat">
					<span>moving today</span><b>{fleetSum.moving} / {fleetRows.length}</b>
				</div>
				<div class="stat"><span>km today</span><b>{fmtKm(fleetSum.km)}</b></div>
				<div class="stat"><span>km · 7 d</span><b>{fmtKm(fleetSum.weekKm)}</b></div>
			</section>

			<section class="card wide">
				<div class="list">
					<div class="row head">
						<span class="name">device</span>
						<span class="spark-h">7 days</span>
						<span class="num">today</span>
						<span class="num">7 d</span>
					</div>
					{#each movers as d (d.key)}
						<button class="row dev" onclick={() => pickDevice(d.key)}>
							<span class="name"
								>{#if d.key === mainDevice}<span class="material-icons main">star</span
									>{/if}{d.name}{#if d.server}<small>· {d.server}</small>{/if}</span
							>
							<span class="spark">
								{#each d.spark as m, i (i)}
									<i
										class:today={fleetDays[i] === todayLabel}
										style:height="{m > 0 ? Math.max(8, (m / d.sparkMax) * 100) : 0}%"
										title="{fleetDays[i]}: {fmtDistance(m)}"
									></i>
								{/each}
							</span>
							<span class="num" class:zero={d.todayKm === 0}
								>{d.todayKm > 0 ? `${fmtKm(d.todayKm)} km` : '–'}</span
							>
							<span class="num strong">{fmtKm(d.km)} km</span>
						</button>
					{/each}
				</div>
			</section>

			{#if idle.length}
				<section class="card wide">
					<div class="card-head">
						<h3>{idle.length} idle</h3>
						<span class="muted">no movement in 7 days</span>
					</div>
					<div class="list">
						{#each idle as d (d.key)}
							<button class="row dev idle" onclick={() => pickDevice(d.key)}>
								<span class="name"
									>{d.name}{#if d.server}<small>· {d.server}</small>{/if}</span
								>
								<span class="num">
									{d.lastFixMs
										? `last seen ${ago(new Date(d.lastFixMs).toISOString())}`
										: 'no data'}
								</span>
							</button>
						{/each}
					</div>
				</section>
			{/if}
		{/if}
	</div>
</main>

<style>
	.pulse {
		position: absolute;
		top: 0;
		right: 0;
		overflow-y: auto;
		scrollbar-gutter: stable; /* same content width whether or not the tab overflows */
		background: #181818;
		color: #eee;
	}
	.wrap {
		display: grid;
		grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
		gap: 14px;
		max-width: 1240px;
		margin: 0 auto;
		padding: 14px 18px 28px;
	}
	.wide,
	.top {
		grid-column: 1 / -1;
	}
	.side {
		grid-column: 2;
		grid-row: span 3;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.trips {
		grid-column: 1;
		align-self: start;
	}
	@media (max-width: 900px) {
		.wrap {
			grid-template-columns: minmax(0, 1fr);
			padding: 10px 10px 24px;
		}
		.side,
		.trips {
			grid-column: 1;
			grid-row: auto;
		}
	}

	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px 14px;
	}
	.device-picker {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.step button {
		display: flex;
		padding: 4px 6px;
	}
	.step button:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.device-picker select {
		min-width: 200px;
		max-width: 60vw;
		padding: 7px 8px;
		background: #232323;
		color: #eee;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		font-size: 13px;
	}
	@media (max-width: 600px) {
		.top {
			display: grid;
			grid-template-columns: auto auto 1fr;
			gap: 8px;
		}
		.device-picker {
			grid-column: 1 / -1;
		}
		.device-picker select {
			flex: 1;
			min-width: 0;
			max-width: none;
		}
		.status {
			grid-row: 1;
			grid-column: 3;
			justify-self: end;
		}
		.hero-tiles {
			display: grid;
			grid-template-columns: repeat(auto-fit, minmax(68px, 1fr));
			width: 100%;
		}
		.mini {
			min-width: 0;
		}
	}
	.star {
		display: flex;
		padding: 4px;
		background: none;
		border: none;
		color: #777;
		cursor: pointer;
	}
	.star.on,
	.star:hover {
		color: #facc15;
	}
	.status {
		margin-left: auto;
		display: flex;
		align-items: center;
		font-size: 12px;
	}
	.err {
		color: #f87171;
	}
	.spinner {
		width: 14px;
		height: 14px;
		border: 2px solid #555;
		border-top-color: #3b82f6;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.card {
		min-width: 0;
		padding: 12px 14px;
		background: #222;
		border: 1px solid #353535;
		border-radius: 10px;
	}
	.card-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		color: #9e9e9e;
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
	}
	.muted {
		color: #777;
		font-size: 11px;
	}
	.hint {
		margin: 4px 0;
		color: #888;
		font-size: 13px;
	}

	.hero {
		background: linear-gradient(160deg, #1f2a3d 0%, #222 45%);
		border-color: #2d3f5e;
	}
	.hero-top {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 6px;
	}
	.eyebrow {
		color: #9fb3d1;
		font-size: 12px;
	}
	.big {
		color: #fff;
		font-size: 44px;
		font-weight: 700;
		line-height: 1.1;
		font-variant-numeric: tabular-nums;
	}
	.big .unit {
		margin-left: 6px;
		color: #9fb3d1;
		font-size: 18px;
		font-weight: 500;
	}
	.big.quiet {
		color: #666;
	}
	.delta {
		color: #bbb;
		font-size: 12.5px;
		font-variant-numeric: tabular-nums;
	}
	.delta.up {
		color: #4ade80;
	}
	.delta.down {
		color: #fca5a5;
	}
	.hero-tiles {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		gap: 8px;
	}
	.mini {
		display: flex;
		flex-direction: column;
		min-width: 78px;
		padding: 7px 10px;
		background: rgba(0, 0, 0, 0.25);
		border: 1px solid #3a4a66;
		border-radius: 8px;
	}
	.mini span {
		color: #9e9e9e;
		font-size: 10.5px;
	}
	.mini b {
		font-size: 17px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.mini small {
		color: #9e9e9e;
		font-size: 10px;
		font-weight: 400;
	}
	.mini.accent {
		border-color: #2c5e38;
	}
	.chart-ph {
		height: 248px;
	}

	.bars {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		gap: 4px;
		height: 128px;
	}
	.bar-col {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		min-width: 0;
		padding: 2px 0;
		background: none;
		border: 1px solid transparent;
		border-radius: 6px;
		color: #9e9e9e;
		font: inherit;
		cursor: pointer;
	}
	.bar-col:hover {
		background: #2a2a2a;
	}
	.bar-col.sel {
		background: #1f2a3d;
		border-color: #3b82f6;
	}
	.bar-km {
		min-height: 13px;
		color: #ddd;
		font-size: 10.5px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.bar-track {
		flex: 1;
		display: flex;
		align-items: flex-end;
		width: 70%;
		max-width: 34px;
		border-bottom: 1px solid #444;
	}
	.bar {
		width: 100%;
		background: linear-gradient(180deg, #60a5fa, #2563eb);
		border-radius: 3px 3px 0 0;
	}
	.bar-col.today .bar {
		background: linear-gradient(180deg, #93c5fd, #3b82f6);
	}
	.bar-day {
		font-size: 10.5px;
	}
	.bar-col.today .bar-day {
		color: #fff;
		font-weight: 700;
	}

	.list {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 8px 10px;
		background: #2a2a2a;
		border: 1px solid #383838;
		border-radius: 7px;
		color: #eee;
		font: inherit;
		font-size: 12.5px;
		text-align: left;
		text-decoration: none;
		cursor: pointer;
	}
	.row:hover {
		border-color: #3b82f6;
	}
	.row.head {
		padding: 0 10px;
		background: none;
		border: none;
		color: #8a8a8a;
		font-size: 10.5px;
		text-transform: uppercase;
		letter-spacing: 0.5px;
		cursor: default;
	}
	.trip .when {
		min-width: 92px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.trip .meter {
		flex: 1;
		min-width: 30px;
		height: 6px;
		background: #333;
		border-radius: 3px;
		overflow: hidden;
	}
	.trip .meter i {
		display: block;
		height: 100%;
		background: #3b82f6;
	}
	.trip .dur,
	.trip .kmh {
		color: #9e9e9e;
		font-size: 11.5px;
		white-space: nowrap;
	}
	.trip .km {
		min-width: 58px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		text-align: right;
		white-space: nowrap;
	}
	.go {
		color: #666;
		font-size: 18px;
	}
	.row:hover .go {
		color: #3b82f6;
	}
	@media (max-width: 520px) {
		.trip .kmh,
		.trip .meter {
			display: none;
		}
	}
	.act {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		color: #93c5fd;
		font-size: 12px;
		text-decoration: none;
	}
	.act .material-icons {
		font-size: 17px;
	}

	.grid2 {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}
	.stat {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 8px 10px;
		background: #2a2a2a;
		border-radius: 7px;
	}
	.stat span {
		color: #9e9e9e;
		font-size: 10.5px;
	}
	.stat b {
		display: flex;
		align-items: center;
		gap: 3px;
		font-size: 17px;
		font-variant-numeric: tabular-nums;
	}
	.streak .material-icons {
		color: #666;
		font-size: 18px;
	}
	.streak.hot .material-icons {
		color: #fb923c;
	}
	.rec .material-icons {
		color: #93c5fd;
		font-size: 18px;
	}
	.rec .rl {
		flex: 1;
		display: flex;
		flex-direction: column;
	}
	.rec small {
		color: #8a8a8a;
		font-size: 10.5px;
	}
	.rec b {
		font-variant-numeric: tabular-nums;
	}
	.bandbar {
		display: flex;
		height: 14px;
		background: #1a1a1a;
		border-radius: 5px;
		overflow: hidden;
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 10px;
		margin-top: 6px;
		color: #bbb;
		font-size: 11px;
	}
	.legend span {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.legend i {
		width: 9px;
		height: 9px;
		border-radius: 2px;
	}
	.legend small {
		color: #777;
	}
	.explore {
		background: linear-gradient(160deg, #1d2a20 0%, #222 60%);
		border-color: #2c5e38;
	}
	.explore-row {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 8px;
	}
	.explore-row b {
		font-size: 28px;
	}
	.kv {
		display: grid;
		grid-template-columns: auto 1fr auto;
		gap: 2px 10px;
		align-items: baseline;
		margin-top: 8px;
		font-size: 13px;
	}
	.kv.two {
		grid-template-columns: auto 1fr;
	}
	.kv b {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.kv span,
	.kv small {
		color: #9e9e9e;
	}
	.kv.bins {
		margin-top: 6px;
	}
	.kv b.hd {
		color: #9e9e9e;
		font-weight: normal;
	}
	.cmp {
		color: #9e9e9e;
		font-size: 12px;
	}
	.cmp.up {
		color: #4ade80;
	}
	.cmp.down {
		color: #fca5a5;
	}

	.fleet-sum {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 8px;
	}
	.dev .name,
	.row.head .name {
		flex: 1;
		min-width: 0;
	}
	.dev .name {
		display: flex;
		align-items: center;
		gap: 4px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dev small {
		color: #8a8a8a;
	}
	.main {
		color: #facc15;
		font-size: 15px;
	}
	.spark,
	.spark-h {
		flex: none;
		width: 84px;
	}
	.spark {
		display: flex;
		align-items: flex-end;
		gap: 2px;
		height: 22px;
		border-bottom: 1px solid #444;
	}
	.spark i {
		flex: 1;
		background: #3b82f6;
		border-radius: 1px 1px 0 0;
		opacity: 0.75;
	}
	.spark i.today {
		background: #93c5fd;
		opacity: 1;
	}
	.num {
		min-width: 64px;
		color: #bbb;
		font-variant-numeric: tabular-nums;
		text-align: right;
		white-space: nowrap;
	}
	.num.strong {
		color: #fff;
		font-weight: 600;
	}
	.num.zero {
		color: #666;
	}
	.idle .name {
		color: #aaa;
	}
</style>
