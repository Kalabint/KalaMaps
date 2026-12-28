<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import StatsFrame from '$lib/components/stats/StatsFrame.svelte';
	import DriveList, { type Drive } from '$lib/components/stats/DriveList.svelte';
	import DriveChart, { driveSeries } from '$lib/components/stats/DriveChart.svelte';
	import type { DriveSeries } from '$lib/shared/engineAttrs';
	import TripLinks from '$lib/components/TripLinks.svelte';
	import PlaceEnds from '$lib/components/PlaceEnds.svelte';
	import { STATS_TOOLS, rememberStatsTool, statsMenuRequest } from '$lib/components/stats/tools';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { statsAccess } from '$lib/stores/statsAccess';
	import { linkedTrip, tripHref, urlSlice } from '$lib/utils/urlState';
	import { summarizeDrives } from '$lib/utils/driveSummary';
	import { applySweep, tapMarks, type DriveMarks } from '$lib/utils/driveMarks';
	import { isoLocal, whenLabel } from '$lib/utils/dateLabels';
	import { fmtDistance, fmtDuration } from '$lib/utils/route_eta.js';

	let {
		data
	}: {
		data: {
			serverNames?: Record<string, string>;
			user?: { prefs?: { mainDevice?: string | null } };
			speedMarks?: number[];
		};
	} = $props();

	interface Device {
		name: string;
		serverId: string;
		serverName: string;
		lastFixMs: number | null;
	}

	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/drives')!;
	const tripUrl = urlSlice('trip');
	const arrival = $page.url;
	/**
	 * The midpoint of a drive named in the URL (a TripLinks link, or this page's
	 * own open row on a reload): the list's range ends on its day, and the row
	 * holding it opens once that range's first load is in.
	 */
	let focus = $state<number | null>(null);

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
	let err = $state<string | null>(null);

	/**
	 * The selection, as on Replay: marked drives, keyed by startedAt so they survive
	 * a list reload. A plain click marks the one row (and opens it); a modifier-click,
	 * a slide over rows or a click while 2+ are marked toggles rows in or out. The
	 * open row follows the last mark. 2+ marks: the summary above the list.
	 */
	interface Mark {
		key: string;
		d: Drive;
	}
	let marks = $state<Mark[]>([]);
	/** A slide is under way: its rows show marked even if they are the only ones. */
	let sliding = $state(false);
	/** The marks as they stood when the slide began. */
	let slideBase: Mark[] | null = null;
	const markOf = (d: Drive): Mark => ({ key: String(d.startedAt), d });

	let openDrive = $state<Drive | null>(null);
	const open = $derived(openDrive?.startedAt ?? null);
	let series = $state(new Map<number, DriveSeries>());
	interface Compare {
		n: number;
		thisMin: number;
		usualMin: number | null;
		fasterThan: number;
		paceKmh: number;
	}
	/** A drive against its own earlier passes of the route (/api/drives/compare). */
	let compare = $state(new Map<number, Compare | null>());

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
			// A linked device is shown even when disabled: the link names it.
			link = linkedTrip(arrival, list);
			const linkedKey = link && deviceRefKey(link.device);
			const shown = list.filter(
				(d) => !d.disabled || deviceRefKey({ serverId: d.serverId, deviceId: d.id }) === linkedKey
			);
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
		if (linked && link?.window) focus = link.window.at;
		else tripUrl.write({ from: null, to: null });
		selected = linked ?? (main && devices.has(main) ? main : (newest?.[0] ?? null));
	});

	// The device changed: the URL names it, and the selection was the old device's.
	$effect(() => {
		if (selected) {
			tripUrl.write({ device: selected });
			marks = [];
		}
	});

	/** The open row is the page's trip window in the URL: written on open, cleared as a pair. */
	function setOpen(d: Drive | null): void {
		openDrive = d;
		tripUrl.write({
			from: d ? new Date(d.startedAt).toISOString() : null,
			to: d ? new Date(d.endedAt).toISOString() : null
		});
	}

	/** The marks' summary, once more than one drive is marked; null below that. */
	const summary = $derived(marks.length > 1 ? summarizeDrives(marks.map((m) => m.d)) : null);
	const todayLabel = isoLocal(new Date());
	/** The listed device's name: the marks can only span this device's drives. */
	const deviceName = $derived(selected ? (devices.get(selected)?.name ?? null) : null);

	/** The marks shrink to the open row alone (none without one). */
	function resetMarks(): void {
		marks = openDrive ? [markOf(openDrive)] : [];
	}

	function onKeydown(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || !marks.length) return;
		e.preventDefault();
		resetMarks();
	}

	/** Opens `d` (null: closes the open row), fetching its series and earlier passes once. */
	async function show(d: Drive | null): Promise<void> {
		if ((d?.startedAt ?? null) === open) return;
		setOpen(d);
		if (!d || series.has(d.startedAt) || !selectedRef) return;
		const t = { ...selectedRef, from: d.startedAt, to: d.endedAt };
		// Each as it arrives: the chart does not wait for the earlier passes.
		await Promise.all([
			driveSeries(t).then((s) => {
				if (s) series = new Map(series).set(d.startedAt, s);
			}),
			fetch(tripHref('/api/drives/compare', t)).then(async (cmp) => {
				if (cmp.ok) compare = new Map(compare).set(d.startedAt, await cmp.json());
			})
		]);
	}

	/** A row's tap, as on Replay: see tapMarks. Clicking the open row again closes it. */
	function tap(d: Drive, e: MouseEvent): void {
		const r = tapMarks(marks, markOf(d), e, open === null ? null : String(open));
		marks = r.marks;
		void show(r.open?.d ?? null);
	}

	/** A slide over rows, or a day header: marks (on) or unmarks them; end: the pointer is up. */
	function slide(rows: Drive[], on: boolean, end: boolean): void {
		slideBase ??= marks;
		const next = applySweep(slideBase, rows.map(markOf), on);
		marks = next;
		if (!end) {
			sliding = true;
			return;
		}
		sliding = false;
		slideBase = null;
		void show(next[next.length - 1]?.d ?? null);
	}

	/** Marked rows show green with 2+ marks, or during a slide (Replay's rule). */
	const shown = $derived(new Set(marks.length > 1 || sliding ? marks.map((m) => m.key) : []));
	const driveMarks: DriveMarks<Drive> = {
		on: (d) => shown.has(String(d.startedAt)),
		tap,
		slide
	};

	const selectedRef = $derived(selected ? parseDeviceRefKey(selected) : null);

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
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Drives</title>
</svelte:head>

<svelte:window onkeydown={onKeydown} />

<StatsFrame current={TOOL.href} bind:menuOpen bind:insetLeft bind:insetBottom />

<main class="drives km-scroll" style:left="{insetLeft}px" style:bottom="{insetBottom}px">
	<div class="wrap">
		<header class="top">
			<select
				class="km-select"
				value={selected ?? ''}
				onchange={(e) => {
					selected = e.currentTarget.value;
					// A linked window that matched no drive is the old device's.
					tripUrl.write({ from: null, to: null });
				}}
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
			{#if err}<span class="status err">{err}</span>{/if}
		</header>

		{#if summary}
			<section class="sel">
				<div class="sel-head">
					<h3>{summary.n} drives selected</h3>
					<button onclick={resetMarks}>Clear</button>
				</div>
				<p class="sel-stats">
					{fmtDistance(summary.m)} · {fmtDuration(summary.s)} driving
					{#if summary.movingS !== null}· {fmtDuration(summary.movingS)} moving{/if}
					{#if summary.avgKmh !== null}· Ø {summary.avgKmh} km/h{/if}
					{#if summary.topKmh !== null}· max {summary.topKmh} km/h{/if}
					· {whenLabel(summary.firstStart, todayLabel)} to {whenLabel(summary.lastEnd, todayLabel)}
					{#if deviceName}· {deviceName}{/if}
				</p>
			</section>
		{/if}

		<DriveList
			device={selected}
			{open}
			{focus}
			onselect={(d) => {
				marks = [markOf(d)];
				void show(d);
			}}
			onopen={(d) => {
				if (d) {
					marks = [markOf(d)];
					void show(d);
				} else setOpen(null);
			}}
			marks={driveMarks}
		>
			{#snippet detail(d)}
				{@const t = selectedRef && { ...selectedRef, from: d.startedAt, to: d.endedAt }}
				<div class="detail">
					<div class="chart">
						{#if series.has(d.startedAt)}
							<DriveChart series={series.get(d.startedAt)!} trip={t} speedMarks={data.speedMarks} />
						{:else}
							<p class="muted">Loading…</p>
						{/if}
					</div>
					{#if t}
						<TripLinks trip={t} />
						<PlaceEnds ends={d} />
						{#if compare.has(d.startedAt)}
							{@const c = compare.get(d.startedAt)}
							<p class="cmp">
								<!-- Route analysis redirects an account without stats access, so it gets the text only. -->
								<svelte:element
									this={$statsAccess ? 'a' : 'span'}
									href={$statsAccess ? tripHref('/statistics/route-analysis', t) : undefined}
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
								</svelte:element>
							</p>
						{/if}
					{/if}
				</div>
			{/snippet}
		</DriveList>
	</div>
</main>

<style>
	.drives {
		position: absolute;
		top: 0;
		right: 0;
		overflow-y: auto;
		background: var(--km-surface-deep);
		color: var(--km-text);
	}
	.wrap {
		--drive-bleed: 18px; /* = the side padding below */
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
	/* The look and the default width come from .km-select (app.css). Device names
	   run long, so this one keeps a cap on how wide the control may grow. */
	select {
		max-width: 60vw;
	}
	.status {
		margin-left: auto;
		display: flex;
		align-items: center;
		font-size: 12px;
	}
	.err {
		color: var(--km-danger);
	}
	.sel {
		padding: 10px 14px;
		background: var(--km-surface-blue);
		border: 1px solid var(--km-accent-30);
		border-radius: 10px;
	}
	.sel-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}
	.sel-head h3 {
		margin: 0;
		color: var(--km-text-muted);
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
	}
	.sel-head button {
		padding: 2px 8px;
		background: none;
		border: 1px solid var(--km-line-soft);
		border-radius: 6px;
		color: var(--km-text-muted);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
	.sel-head button:hover {
		color: var(--km-text);
		border-color: var(--km-accent);
	}
	.sel-stats {
		margin: 6px 0 0;
		font-size: 13px;
		line-height: 1.5;
	}
	.muted {
		color: var(--km-text-faint-2);
		font-size: 12px;
	}
	.chart {
		padding: 6px 0 12px;
	}
	.detail {
		--trip-links-bleed: var(--drive-bleed);
		margin: 0 calc(-1 * var(--drive-bleed));
		padding: 6px var(--drive-bleed) 12px;
	}
	.cmp {
		margin: 0;
		color: var(--km-text-3);
		font-size: 13px;
	}
	.cmp a {
		color: var(--km-text-3);
		text-decoration: underline dotted var(--km-text-faint-2);
		text-underline-offset: 3px;
	}
	.cmp a:hover {
		color: var(--km-accent);
		text-decoration-color: var(--km-accent);
	}
	@media (max-width: 600px) {
		.wrap {
			--drive-bleed: 10px;
			padding: 10px 10px 24px;
		}
		select {
			flex: 1;
			min-width: 0;
			max-width: none;
		}
	}
</style>
