<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import StatsFrame from '$lib/components/stats/StatsFrame.svelte';
	import DriveTimeline from '$lib/components/stats/DriveTimeline.svelte';
	import DriveChart, { driveSeries } from '$lib/components/stats/DriveChart.svelte';
	import TripLinks from '$lib/components/TripLinks.svelte';
	import { STATS_TOOLS, rememberStatsTool, statsMenuRequest } from '$lib/components/stats/tools';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { linkedTrip, rowAt, tripHref, urlSlice } from '$lib/utils/urlState';
	import { localMidnight } from '$lib/utils/pulseCurves';
	import { clockAt, fullDate, isoLocal, longDay } from '$lib/utils/dateLabels';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';

	let {
		data
	}: {
		data: {
			serverNames?: Record<string, string>;
			user?: { prefs?: { mainDevice?: string | null } };
		};
	} = $props();

	interface Drive {
		day: string;
		startedAt: number;
		endedAt: number;
		durationS: number;
		distanceM: number;
		maxKmh: number;
		cut: boolean;
	}
	interface Device {
		name: string;
		serverId: string;
		serverName: string;
		lastFixMs: number | null;
	}

	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/drives')!;
	/** One request's window, days. */
	const WINDOW_D = 7;
	/** A load keeps paging back until it has this many drives, or MAX_ROUNDS windows. */
	const FILL = 12;
	const MAX_ROUNDS = 6;
	const DAY_MS = 86_400_000;

	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	const tripUrl = urlSlice('trip');
	const arrival = $page.url;
	/**
	 * A drive named in the URL (a TripLinks link, or this page's own open row on a
	 * reload), until its row is looked for. Its device's range ends on the local
	 * day of its midpoint, and the row holding that midpoint opens once that
	 * range's first load is in.
	 */
	let pending: { key: string; at: number } | null = null;

	let menuOpen = $state(false);
	let insetLeft = $state(0);
	let insetBottom = $state(0);
	if (browser) rememberStatsTool(TOOL.href);
	$effect(() => {
		if (browser && $statsMenuRequest > 0) {
			menuOpen = !menuOpen;
			statsMenuRequest.set(0);
		}
	});

	let devices = $state(new Map<string, Device>());
	let selected = $state<string | null>(null);

	let timeline = $state<{ today: string; days: [string, number][] } | null>(null);
	let from = $state('');
	let to = $state('');

	let drives = $state<Drive[]>([]);
	/** Upper bound (epoch ms) of what is not loaded yet. */
	let cursor = 0;
	let done = $state(false);
	let loading = $state(false);
	let err = $state<string | null>(null);
	let gen = 0;

	let open = $state<number | null>(null);
	let series = $state(new Map<number, Partial<Record<string, (number | null)[]>>>());
	interface Compare {
		n: number;
		thisMin: number;
		usualMin: number | null;
		fasterThan: number;
		paceKmh: number;
	}
	/** A drive against its own earlier passes of the route (/api/drives/compare). */
	let compare = $state(new Map<number, Compare | null>());
	let sentinel = $state<HTMLDivElement>();

	/** A day label shifted by n days (label arithmetic, so DST cannot skew it). */
	const shift = (day: string, n: number) =>
		new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
	const activeDays = $derived(timeline?.days.map(([d]) => d) ?? []);

	onMount(async () => {
		let link: ReturnType<typeof linkedTrip> = null;
		try {
			const res = await fetch('/api/devices');
			const list: {
				serverId: string;
				id: number;
				name: string;
				disabled?: boolean;
				lastFixtime?: string | null;
			}[] = res.ok ? await res.json() : [];
			const shown = list.filter((d) => !d.disabled);
			link = linkedTrip(arrival, shown);
			devices = new Map(
				shown.map((d) => [
					deviceRefKey({ serverId: d.serverId, deviceId: d.id }),
					{
						name: d.name,
						serverId: d.serverId,
						serverName: data.serverNames?.[d.serverId] ?? d.serverId,
						lastFixMs: d.lastFixtime ? Date.parse(d.lastFixtime) : null
					}
				])
			);
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		}
		const main = data.user?.prefs?.mainDevice ?? null;
		const newest = [...devices].sort((a, b) => (b[1].lastFixMs ?? 0) - (a[1].lastFixMs ?? 0))[0];
		const linked = link ? deviceRefKey(link.device) : null;
		if (linked && link?.window) pending = { key: linked, at: link.window.at };
		else tripUrl.write({ from: null, to: null });
		selected = linked ?? (main && devices.has(main) ? main : (newest?.[0] ?? null));
	});

	// The device changed: its history, then a range ending at its last active day,
	// or on the linked drive's day once.
	$effect(() => {
		const key = selected;
		if (!key) return;
		tripUrl.write({ device: key });
		timeline = null;
		drives = [];
		void (async () => {
			try {
				const qs = new URLSearchParams({ device: key, tz });
				const res = await fetch(`/api/drives/timeline?${qs}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const tl = await res.json();
				if (key !== selected) return;
				const last = tl.days.length ? tl.days[tl.days.length - 1][0] : tl.today;
				const end = pending?.key === key ? isoLocal(new Date(pending.at)) : last;
				to = end;
				from = shift(end, 1 - WINDOW_D);
				timeline = tl;
			} catch (e) {
				err = e instanceof Error ? e.message : String(e);
			}
		})();
	});

	// The range changed: start the list again from its newest end.
	$effect(() => {
		if (!timeline || !from || !to || !selected) return;
		gen++;
		drives = [];
		if (untrack(() => open) !== null) setOpen(null);
		err = null;
		cursor = localMidnight(shift(to, 1));
		done = false;
		loading = false;
		untrack(() => void loadMore());
	});

	/**
	 * Pages back from `cursor` one window at a time. Each window ends at the next
	 * day the timeline shows activity on, so an idle month costs no requests.
	 */
	async function loadMore(): Promise<void> {
		if (loading || done || !selected || !timeline) return;
		const my = ++gen;
		loading = true;
		const start = localMidnight(from);
		let got = 0;
		try {
			for (let round = 0; round < MAX_ROUNDS && got < FILL; round++) {
				const day = activeDays.findLast((d) => d >= from && localMidnight(d) < cursor);
				if (!day) {
					done = true;
					break;
				}
				const winTo = Math.min(cursor, localMidnight(shift(day, 1)));
				const winFrom = Math.max(start, localMidnight(shift(day, 1 - WINDOW_D)));
				const qs = new URLSearchParams({
					device: selected,
					tz,
					from: new Date(winFrom).toISOString(),
					to: new Date(winTo).toISOString()
				});
				const res = await fetch(`/api/drives?${qs}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const body: { drives: Drive[] } = await res.json();
				if (my !== gen) return;
				drives = [...drives, ...body.drives];
				got += body.drives.length;
				cursor = winFrom;
				if (cursor <= start) {
					done = true;
					break;
				}
			}
		} catch (e) {
			if (my === gen) err = e instanceof Error ? e.message : String(e);
		} finally {
			if (my === gen) loading = false;
		}
		// The linked drive, once the range it set has loaded: the row holding its
		// midpoint, else the list stays closed and the URL says so.
		const linkedRow = my === gen && pending?.key === selected ? rowAt(drives, pending.at) : null;
		if (my === gen && pending) {
			pending = null;
			if (linkedRow) void toggle(linkedRow);
			else tripUrl.write({ from: null, to: null });
		}
		// The observer only fires on a change: a list shorter than the screen
		// leaves the sentinel in view, so keep filling while it is.
		await tick();
		if (linkedRow) document.querySelector('.row.open')?.scrollIntoView({ block: 'nearest' });
		if (my === gen && !done && !err && sentinel) {
			const r = sentinel.getBoundingClientRect();
			if (r.top < window.innerHeight) void loadMore();
		}
	}

	// Lazy loading: the sentinel under the list asks for the next windows.
	$effect(() => {
		if (!sentinel) return;
		const io = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) void loadMore();
		});
		io.observe(sentinel);
		return () => io.disconnect();
	});

	/** The open row is the page's trip window in the URL: written on open, cleared as a pair. */
	function setOpen(d: Drive | null): void {
		open = d ? d.startedAt : null;
		tripUrl.write({
			from: d ? new Date(d.startedAt).toISOString() : null,
			to: d ? new Date(d.endedAt).toISOString() : null
		});
	}

	async function toggle(d: Drive): Promise<void> {
		setOpen(open === d.startedAt ? null : d);
		if (open === null || series.has(d.startedAt) || !selectedRef) return;
		const t = { ...selectedRef, from: d.startedAt, to: d.endedAt };
		const [s, cmp] = await Promise.all([driveSeries(t), fetch(tripHref('/api/drives/compare', t))]);
		if (s) series = new Map(series).set(d.startedAt, s);
		if (cmp.ok) compare = new Map(compare).set(d.startedAt, await cmp.json());
	}

	const selectedRef = $derived(selected ? parseDeviceRefKey(selected) : null);

	const groups = $derived.by(() => {
		const out: { day: string; drives: Drive[]; m: number; s: number }[] = [];
		for (const d of drives) {
			const g = out[out.length - 1];
			if (g && g.day === d.day) {
				g.drives.push(d);
				g.m += d.distanceM;
				g.s += d.durationS;
			} else out.push({ day: d.day, drives: [d], m: d.distanceM, s: d.durationS });
		}
		return out;
	});
	const totalM = $derived(drives.reduce((a, d) => a + d.distanceM, 0));
	const totalS = $derived(drives.reduce((a, d) => a + d.durationS, 0));

	const deviceGroups = $derived.by(() => {
		const m = new Map<string, { label: string; devices: { key: string; name: string }[] }>();
		for (const [key, d] of devices) {
			const label = d.serverName || d.serverId;
			const g = m.get(label) ?? { label, devices: [] };
			g.devices.push({ key, name: d.name });
			m.set(label, g);
		}
		for (const g of m.values()) g.devices.sort((a, b) => a.name.localeCompare(b.name));
		return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
	});

	const avgKmh = (d: Drive) =>
		d.durationS > 0 ? Math.round(d.distanceM / 1000 / (d.durationS / 3600)) : null;
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Drives</title>
</svelte:head>

<StatsFrame current={TOOL.href} bind:menuOpen bind:insetLeft bind:insetBottom />

<main class="drives km-scroll" style:left="{insetLeft}px" style:bottom="{insetBottom}px">
	<div class="wrap">
		<header class="top">
			<select
				value={selected ?? ''}
				onchange={(e) => (selected = e.currentTarget.value)}
				aria-label="Device"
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
			<div class="status">
				{#if loading}<span class="spinner"></span>{:else if err}<span class="err">{err}</span>{/if}
			</div>
		</header>

		<section class="card">
			{#if timeline}
				<DriveTimeline days={timeline.days} today={timeline.today} bind:from bind:to />
			{:else if selected}
				<p class="muted">Loading the device's history…</p>
			{/if}
		</section>

		<section class="card">
			<div class="card-head">
				<h3>drives</h3>
				<span class="muted">
					{drives.length}{done ? '' : '+'}
					{drives.length === 1 ? 'drive' : 'drives'} · {fmtDistance(totalM)} · {fmtDuration(totalS)}
					{#if !done}· loaded so far{/if}
				</span>
			</div>
			{#each groups as g (g.day)}
				<div class="day">
					<span>{longDay(g.day)}</span>
					<span class="muted">{g.drives.length} · {fmtDistance(g.m)} · {fmtDuration(g.s)}</span>
				</div>
				{#each g.drives as d (d.startedAt)}
					{@const isOpen = open === d.startedAt && selectedRef}
					<!-- Links beside the button, not in it: an <a> may not sit inside a <button>. -->
					<div class="rowline" class:open={isOpen}>
						<button class="row" class:open={open === d.startedAt} onclick={() => toggle(d)}>
							<span class="when">{clockAt(d.startedAt)}–{clockAt(d.endedAt)}{d.cut ? '+' : ''}</span
							>
							<span>{fmtDuration(d.durationS)}</span>
							<span class="km">{fmtDistance(d.distanceM)}</span>
							<span class="muted">Ø {avgKmh(d) ?? '–'} · max {d.maxKmh} km/h</span>
						</button>
						{#if isOpen}
							<TripLinks trip={{ ...selectedRef, from: d.startedAt, to: d.endedAt }} />
						{/if}
					</div>
					{#if isOpen}
						{@const t = { ...selectedRef, from: d.startedAt, to: d.endedAt }}
						<div class="detail">
							{#if compare.has(d.startedAt)}
								{@const c = compare.get(d.startedAt)}
								<p class="cmp">
									<a
										href={tripHref('/statistics/route-analysis', t)}
										title="Earlier passes covering 60 % of this drive's cells, same direction, median moving speed within 1.5x of {c?.paceKmh ??
											'–'} km/h"
									>
										{#if c && c.n > 0}
											{c.n} earlier {c.n === 1 ? 'pass' : 'passes'} of this route at this pace · usual
											{c.usualMin}
											min · this one {c.thisMin} min · faster than {c.fasterThan} of {c.n}
										{:else}
											No earlier pass of this route in this direction at this pace.
										{/if}
									</a>
								</p>
							{/if}
							{#if series.has(d.startedAt)}
								<DriveChart series={series.get(d.startedAt)!} />
							{:else}
								<p class="muted">Loading…</p>
							{/if}
						</div>
					{/if}
				{/each}
			{:else}
				{#if done && !loading}<p class="muted">No drives in this range.</p>{/if}
			{/each}
			<div bind:this={sentinel} class="sentinel">
				{#if loading}<span class="spinner"></span>{:else if !done && timeline}
					<button class="more" onclick={() => loadMore()}>Load older drives</button>
				{:else if done && drives.length}
					<span class="muted">No more drives between {fullDate(from)} and {fullDate(to)}.</span>
				{/if}
			</div>
		</section>
	</div>
</main>

<style>
	.drives {
		position: absolute;
		top: 0;
		right: 0;
		overflow-y: auto;
		background: #181818;
		color: #eee;
	}
	.wrap {
		display: flex;
		flex-direction: column;
		gap: 14px;
		max-width: 1000px;
		margin: 0 auto;
		padding: 14px 18px 28px;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	select {
		min-width: 200px;
		max-width: 60vw;
		padding: 7px 8px;
		background: #232323;
		color: #eee;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		font-size: 13px;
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
		font-size: 12px;
	}
	.day {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin: 12px 0 4px;
		padding-bottom: 4px;
		border-bottom: 1px solid #333;
		font-size: 13px;
		font-weight: 600;
	}
	.rowline {
		display: flex;
		align-items: center;
		gap: 8px;
		padding-right: 8px;
		border-radius: 6px;
	}
	.rowline:hover,
	.rowline.open {
		background: #2b2b2b;
	}
	.row {
		display: grid;
		grid-template-columns: 12.5em 5em 5.5em 1fr;
		align-items: baseline;
		gap: 8px;
		flex: 1;
		min-width: 0;
		padding: 7px 6px;
		background: none;
		border: none;
		border-radius: 6px;
		color: #ddd;
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}
	.when {
		white-space: nowrap;
	}
	.km {
		font-weight: 600;
		color: #fff;
	}
	.detail {
		padding: 6px 6px 12px;
	}
	.cmp {
		margin: 0 0 6px;
		font-size: 13px;
	}
	.cmp a {
		color: #c8c8c8;
		text-decoration: underline dotted #777;
		text-underline-offset: 3px;
	}
	.cmp a:hover {
		color: #6ab0ff;
		text-decoration-color: #6ab0ff;
	}
	.sentinel {
		display: flex;
		justify-content: center;
		padding: 10px 0 2px;
		min-height: 20px;
	}
	.more {
		background: #232323;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		color: #ccc;
		padding: 6px 12px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	@media (max-width: 600px) {
		.wrap {
			padding: 10px 10px 24px;
		}
		select {
			flex: 1;
			min-width: 0;
			max-width: none;
		}
		.row {
			grid-template-columns: auto auto 1fr;
			gap: 2px 10px;
		}
		.row .muted {
			grid-column: 1 / -1;
		}
	}
</style>
