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
	import { clockAt, dayLabel, longDay, whenLabel } from '$lib/utils/dateLabels';
	import { SPEED_BANDS, speedBandColor } from '$lib/utils/speedBands';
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

	// ── Personal / General ───────────────────────────────────────────────────
	// The page's own split: Personal answers "how am I doing" for one device,
	// General answers "how are my devices doing" across the fleet. Forcing both
	// jobs onto a single device-centric view (the previous shape) is what made
	// the page a destination instead of the "starter base" it is meant to be.
	let tab = $state<'personal' | 'general'>('personal');

	// ── Data ─────────────────────────────────────────────────────────────────
	interface DayCell {
		day: string;
		distanceM: number;
		movingS: number;
		rows: number;
		trips: number;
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
	interface CellDiscovery {
		newToday: number;
		newThisWeek: number;
		newLastWeek: number;
		totalEver: number;
	}
	interface SpeedBandRow {
		label: string;
		seconds: number;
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
	let cellDiscovery = $state<CellDiscovery | null>(null);
	let speedBands = $state<SpeedBandRow[]>([]);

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
		const today = cells.find((c) => c.day === todayLabel);
		return {
			todayKm: (today?.distanceM ?? 0) / 1000,
			todayMovingS: today?.movingS ?? 0,
			todayTripsCount: today?.trips ?? 0,
			weekKm: closed.reduce((a, c) => a + c.distanceM, 0) / 1000,
			daysActive: closed.filter((c) => c.distanceM > 0).length,
			weekTrips: closed.reduce((a, c) => a + c.trips, 0)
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
	 * Per-device window figures for the General tab.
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
	 */
	const deviceTotals = $derived(
		rows
			.filter((r) => devices.has(r.key))
			.map((r) => {
				const byDay = new Map(r.byDay.map((c) => [c.day, c]));
				const todayCell = todayLabel ? byDay.get(todayLabel) : undefined;
				const closedDays = days.filter((d) => d !== todayLabel);
				const km = closedDays.reduce((a, d) => a + (byDay.get(d)?.distanceM ?? 0), 0) / 1000;
				const active = closedDays.filter((d) => (byDay.get(d)?.distanceM ?? 0) > 0).length;
				const weekTrips = closedDays.reduce((a, d) => a + (byDay.get(d)?.trips ?? 0), 0);
				return {
					key: r.key,
					name: devices.get(r.key)?.name ?? `Device ${r.deviceId}`,
					// Two servers can each have a "Phone". Suffix the server so the
					// rows are tellable apart, but only when the name is not already
					// unique — the common single-server case stays uncluttered.
					label: isNameUnique(r.key) ? '' : ` · ${devices.get(r.key)?.serverName ?? ''}`,
					todayKm: (todayCell?.distanceM ?? 0) / 1000,
					todayTrips: todayCell?.trips ?? 0,
					km,
					active,
					weekTrips,
					/** Moved in the window, or not. Drives the section split. */
					live: km > 0 || active > 0 || (todayCell?.distanceM ?? 0) > 0,
					lastFixMs: r.lastFixMs ?? devices.get(r.key)?.lastFixMs ?? null
				};
			})
			.sort(
				(a, b) =>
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
			cellDiscovery = body.cellDiscovery ?? null;
			speedBands = body.speedBands ?? [];
			// Default the selection so the chart is never blank on first paint.
			// Fires only when nothing valid is selected — a device named in the URL,
			// or one the user just picked, is kept.
			if (!selected || !rows.some((r) => r.key === selected)) {
				selected = defaultPulseDevice(ranked)?.key ?? null;
				// The response was scoped to the PREVIOUS selection (or to every
				// device), so it carries no per-device detail for this one: ask again.
				if (selected) await loadPrimaryDetail(selected);
			}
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

	/** Trips + cell discovery + speed bands for one device; the /api/pulse call
	 * scoped to `device` returns all three per-device details in one response. */
	async function loadPrimaryDetail(key: string): Promise<void> {
		try {
			const qs = new URLSearchParams({ tz, days: '7', device: key });
			const res = await fetch(`/api/pulse?${qs}`);
			if (!res.ok) return;
			const body = await res.json();
			todayTrips = body.deviceTrips?.trips ?? [];
			cellDiscovery = body.cellDiscovery ?? null;
			speedBands = body.speedBands ?? [];
		} catch {
			/* the day rollup already on screen degrades gracefully without these */
		}
	}

	function pickDevice(key: string) {
		selected = key;
		void loadPrimaryDetail(key);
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

	/** Bar height as a percentage of the window peak, floored so a nonzero day shows. */
	function barPct(m: number, peak: number): number {
		if (m <= 0) return 0;
		return Math.max(3, Math.round((m / peak) * 100));
	}
	const peak = $derived(Math.max(1000, ...chart.filter((c) => c !== null).map((c) => c.distanceM)));

	/** Speed-band bars: each segment's share of the window's total moving time. */
	const bandTotal = $derived(
		Math.max(
			1,
			speedBands.reduce((a, b) => a + b.seconds, 0)
		)
	);
	function bandPct(seconds: number): number {
		return Math.round((seconds / bandTotal) * 1000) / 10;
	}
	function bandColorCss(label: string): string {
		const band = SPEED_BANDS.find((b) => b.label === label);
		if (!band) return '#3b82f6';
		const [r, g, b] = speedBandColor(band);
		return `rgb(${r}, ${g}, ${b})`;
	}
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
				<span class="status-text">
					{devices.size}
					{devices.size === 1 ? 'device' : 'devices'} · last {days.length} days · {tz}
				</span>
			{/if}
		</div>

		<div class="tabbar" role="tablist">
			<button
				class="tab"
				class:on={tab === 'personal'}
				role="tab"
				aria-selected={tab === 'personal'}
				onclick={() => (tab = 'personal')}>Personal</button
			>
			<button
				class="tab"
				class:on={tab === 'general'}
				role="tab"
				aria-selected={tab === 'general'}
				onclick={() => (tab = 'general')}>General</button
			>
		</div>

		{#if tab === 'personal'}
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
				<!-- Today. Partial by construction: the day is not over, so the
				     figures are "so far" and are excluded from every average below.

				     A silent device reports its silence as a dash and a date, not as
				     prose — the last-fix date is the fact; the dash says the rest. -->
				<div class="sub">today · {todayLabel ? longDay(todayLabel) : ''}</div>
				<div class="hero" class:quiet={staleness.stale}>
					<div class="hero-head">
						<span>distance travelled</span>
						{#if staleness.lastMs}
							<span>last fix {whenLabel(staleness.lastMs, todayLabel)}</span>
						{/if}
					</div>
					{#if staleness.stale}
						<div class="hero-number stale">—</div>
					{:else}
						<div class="hero-number">{fmtDistance(totals.todayKm * 1000)}</div>
						<div class="hero-sub">
							so far · {totals.todayTripsCount}
							{totals.todayTripsCount === 1 ? 'trip' : 'trips'}
						</div>
					{/if}
				</div>

				<div class="tile-row">
					<div class="tile">
						<div class="t-label">moving</div>
						<div class="t-value">{fmtDuration(totals.todayMovingS)}</div>
						<div class="t-sub">today</div>
					</div>
					<div class="tile">
						<div class="t-label">trips</div>
						<div class="t-value">{totals.todayTripsCount}</div>
						<div class="t-sub">today</div>
					</div>
					{#if cellDiscovery}
						<div class="tile gamify">
							<div class="t-label">new cells</div>
							<div class="t-value">{cellDiscovery.newToday}</div>
							<div class="t-sub">
								{cellDiscovery.newLastWeek} last week
							</div>
						</div>
					{/if}
				</div>

				<div class="sub">this week · so far</div>
				<div class="tile-row">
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
					<div class="tile">
						<div class="t-label">trips</div>
						<div class="t-value">{totals.weekTrips}</div>
						<div class="t-sub">last {windowDays} full days</div>
					</div>
				</div>

				{#if cellDiscovery}
					<div class="sub">
						cells explored this week
						<span class="sub-note">{cellDiscovery.totalEver} ever</span>
					</div>
					<div class="gamify-row">
						<div class="gamify-num">{cellDiscovery.newThisWeek}</div>
						<div class="gamify-cmp">
							{#if cellDiscovery.newThisWeek > cellDiscovery.newLastWeek}
								<span class="up">▲ up from {cellDiscovery.newLastWeek} last week</span>
							{:else if cellDiscovery.newThisWeek < cellDiscovery.newLastWeek}
								<span class="down">▼ down from {cellDiscovery.newLastWeek} last week</span>
							{:else}
								<span class="flat">same as last week ({cellDiscovery.newLastWeek})</span>
							{/if}
						</div>
					</div>
				{/if}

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

				{#if speedBands.length > 0 && bandTotal > 0}
					<div class="sub">time at speed · last {days.length} days · km/h</div>
					<div class="bandbar">
						{#each speedBands as b (b.label)}
							{#if b.seconds > 0}
								<div
									class="band-seg"
									style:width="{bandPct(b.seconds)}%"
									style:background={bandColorCss(b.label)}
									title="{b.label} km/h — {fmtDuration(b.seconds)}"
								></div>
							{/if}
						{/each}
					</div>
					<div class="band-legend">
						{#each speedBands as b (b.label)}
							<span class="band-key">
								<i style:background={bandColorCss(b.label)}></i>{b.label}
							</span>
						{/each}
					</div>
				{/if}

				<!-- Today's trips: a plain list, each linking into /trip-replay for
				     the map view. Dropped the on-page map panel and its geometry
				     fetch — the most expensive, most specialised thing on a page
				     whose job is an overview, and shape already has a home one tap
				     away. -->
				<div class="sub">today's trips</div>
				{#if todayTrips.length === 0}
					<p class="hint">No trips yet today.</p>
				{:else}
					<div class="pr">
						{#each todayTrips as t (t.startedAt)}
							<a class="pr-row trip-row" href={replayHref(t)} title="Open in replay">
								<span class="pr-name">{clockAt(t.startedAt)}</span>
								<span class="pr-age">{fmtDuration(t.durationS)}</span>
								<span class="pr-rate">{fmtDistance(t.distanceM)}</span>
								<span class="material-icons go">chevron_right</span>
							</a>
						{/each}
					</div>
				{/if}
			{/if}
		{:else}
			<!-- General: how the fleet is doing, split by device — the SAME
			     activity window as Personal, just not funnelled through one
			     device's selection. -->
			<div class="sub">today · {todayLabel ? longDay(todayLabel) : ''} · by device</div>
			<div class="pr">
				<div class="pr-row pr-head">
					<span class="pr-name">device</span>
					<span class="pr-age">trips</span>
					<span class="pr-rate">km</span>
				</div>
				{#each movers as d (d.key)}
					<button class="pr-row as-row" onclick={() => pickDevice(d.key)}>
						<span class="pr-name">{d.name}{d.label}</span>
						<span class="pr-age">{d.todayTrips}</span>
						<span class="pr-rate">{fmtDistance(d.todayKm * 1000)}</span>
					</button>
				{/each}
			</div>

			<div class="sub">
				this week · last {windowDays} full days · by device
			</div>
			<div class="pr">
				<div class="pr-row pr-head">
					<span class="pr-name">device</span>
					<span class="pr-age">days · trips</span>
					<span class="pr-rate">km</span>
				</div>
				{#each movers as d (d.key)}
					<button class="pr-row as-row" onclick={() => pickDevice(d.key)}>
						<span class="pr-name">{d.name}{d.label}</span>
						<span class="pr-age">{d.active} · {d.weekTrips}</span>
						<span class="pr-rate">{fmtDistance(d.km * 1000)}</span>
					</button>
				{/each}
			</div>

			{#if quietDevices.length > 0}
				<div class="sub">
					{quietDevices.length} idle
					<span class="sub-note">no movement in the last {windowDays} days</span>
				</div>
				<div class="pr scroll">
					{#each quietDevices as d (d.key)}
						<button class="pr-row idle as-row" onclick={() => pickDevice(d.key)}>
							<span class="pr-name">{d.name}{d.label}</span>
							<!-- For an idle device the useful fact is when it was last
							     heard, not a distance it never covered. -->
							<span class="pr-age" class:none={!d.lastFixMs}>
								{d.lastFixMs ? `last seen ${ago(new Date(d.lastFixMs).toISOString())}` : 'no data'}
							</span>
						</button>
					{/each}
				</div>
			{/if}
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
	.tabbar {
		display: flex;
		gap: 6px;
		border-bottom: 1px solid #444;
		margin-bottom: 4px;
	}
	.tab {
		flex: 1;
		background: none;
		border: none;
		border-bottom: 2px solid transparent;
		color: #9e9e9e;
		font-size: 13px;
		font-weight: 600;
		padding: 8px 4px;
		cursor: pointer;
	}
	.tab.on {
		color: #fff;
		border-bottom-color: #3b82f6;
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
	.tile-row {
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
	.tile.gamify {
		border-color: #3b82f6;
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
	.gamify-row {
		display: flex;
		align-items: baseline;
		gap: 10px;
		background: #1e2a1e;
		border: 1px solid #2c5e38;
		border-radius: 6px;
		padding: 10px 12px;
	}
	.gamify-num {
		color: #fff;
		font-size: 26px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.gamify-cmp {
		font-size: 12px;
	}
	.gamify-cmp .up {
		color: #4ade80;
	}
	.gamify-cmp .down {
		color: #f87171;
	}
	.gamify-cmp .flat {
		color: #9e9e9e;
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
	.bandbar {
		display: flex;
		height: 14px;
		border-radius: 4px;
		overflow: hidden;
		background: #1e1e1e;
		border: 1px solid #444;
	}
	.band-seg {
		height: 100%;
	}
	.band-legend {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin-top: 4px;
		font-size: 11px;
		color: #9e9e9e;
	}
	.band-key {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.band-key i {
		width: 9px;
		height: 9px;
		border-radius: 2px;
		display: inline-block;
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
	.pr-row.pr-head {
		background: none;
		border: none;
		padding: 2px 10px;
		color: #9e9e9e;
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.5px;
	}
	.pr-row.pr-head .pr-rate {
		color: #9e9e9e;
		font-weight: 400;
	}
	.pr-row.as-row {
		width: 100%;
		text-align: left;
		font: inherit;
		cursor: pointer;
	}
	.pr-row.as-row:hover {
		border-color: #3b82f6;
	}
	/* A trip is a link into replay, so it reads as one. */
	.trip-row {
		text-decoration: none;
		color: inherit;
	}
	.trip-row:hover {
		border-color: #3b82f6;
	}
	.trip-row .go {
		font-size: 16px;
		color: #666;
	}
	.trip-row:hover .go {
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
	.pr-age {
		color: #9e9e9e;
		font-size: 11.5px;
	}
	.pr-rate {
		color: #fff;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		min-width: 50px;
		text-align: right;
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
