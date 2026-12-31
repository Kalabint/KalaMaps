<!--
  One device's drives: its timeline strip picks a day range (t_start, t_end,
  whose date controls are the page's), or the page hands one in (range), and the
  range's drives list newest first in day groups, the
  next windows loading as the list scrolls. What a row does is the page's
  (onselect, or `marks` when the page marks drives by tap and slide), and so is
  what shows under the open row (detail): Drives opens the drive's detail,
  Replay loads it.
-->
<script lang="ts" module>
	import type { Ends } from '$lib/utils/places';

	/** A drive as /api/drives answers it. */
	export interface Drive extends Ends {
		day: string;
		startedAt: number;
		endedAt: number;
		durationS: number;
		distanceM: number;
		maxKmh: number;
		cut: boolean;
	}

	/** One device's list as it stands, for a list that merges several. */
	export interface DriveFeed {
		drives: Drive[];
		done: boolean;
		loading: boolean;
		err: string | null;
		more: () => Promise<void>;
	}

	const DAY_MS = 86_400_000;

	/** A day label shifted by n days (label arithmetic, so DST cannot skew it). */
	export const shiftDay = (day: string, n: number) =>
		new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

	/** Consecutive drives of one day, with the day's metres and seconds. */
	export function dayGroups<T extends Drive>(drives: readonly T[]) {
		const out: { day: string; drives: T[]; m: number; s: number }[] = [];
		for (const d of drives) {
			const g = out[out.length - 1];
			if (g && g.day === d.day) {
				g.drives.push(d);
				g.m += d.distanceM;
				g.s += d.durationS;
			} else out.push({ day: d.day, drives: [d], m: d.distanceM, s: d.durationS });
		}
		return out;
	}

	/** Distance over duration, km/h; null for a drive with no duration. */
	export const avgKmh = (d: Drive) =>
		d.durationS > 0 ? Math.round(d.distanceM / 1000 / (d.durationS / 3600)) : null;
</script>

<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import { get } from 'svelte/store';
	import { goneDevices } from '$lib/stores/devices';
	import { browser } from '$app/environment';
	import DriveRows from '$lib/components/insights/DriveRows.svelte';
	import DriveTimeline from '$lib/components/insights/DriveTimeline.svelte';
	import { endOfDay } from 'date-fns';
	import { rowAt } from '$lib/utils/urlState';
	import LoadSentinel from '$lib/components/insights/LoadSentinel.svelte';
	import type { DriveMarks } from '$lib/utils/driveMarks';
	import { localMidnight } from '$lib/utils/pulseCurves';
	import { fullDate, isoLocal, whenLabel } from '$lib/utils/dateLabels';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';

	let {
		device,
		name = null,
		range = null,
		open = null,
		focus = null,
		onselect,
		onopen,
		onstate,
		detail,
		marks,
		t_start = $bindable(new Date()),
		t_end = $bindable(new Date())
	}: {
		/** deviceRefKey of the device listed. */
		device: string | null;
		/**
		 * The device's name, for a page listing several: the head names it and
		 * stays in view while its rows scroll by.
		 */
		name?: string | null;
		/**
		 * The window listed (epoch ms, drives starting in [from, to)), which then
		 * shows no timeline strip of its own; null: the strip picks a day range.
		 */
		range?: { from: number; to: number } | null;
		/** startedAt of the row shown open; detail renders under it. */
		open?: number | null;
		/**
		 * A time (epoch ms) in the first device listed: its range ends on the local
		 * day holding it instead of the last active day, and onopen gets the row
		 * holding it once that range's first load is in. When no row holds it, the
		 * list says so and onopen is not called, so the host keeps the window.
		 */
		focus?: number | null;
		/** A row was clicked; the event rides along for the host's Ctrl/Shift handling. */
		onselect: (d: Drive, e: MouseEvent) => void;
		/**
		 * The list's own: focus's row, and null when a new range drops the open row
		 * (or the unmatched focus), or when the focus could not be looked for.
		 */
		onopen?: (d: Drive | null) => void;
		/**
		 * Reports the list's loaded drives (newest first), whether more are to load,
		 * the error that stopped it, and `more`, which pages one step back: what a
		 * list merging several devices needs of this one.
		 */
		onstate?: (s: DriveFeed) => void;
		detail?: Snippet<[Drive]>;
		/** Rows marked by tap and slide (DriveRows), instead of onselect. */
		marks?: DriveMarks<Drive>;
		/** The strip's range, for the page's date controls; unused with `range`. */
		t_start?: Date;
		t_end?: Date;
	} = $props();

	/** One request's window, days. */
	const WINDOW_D = 7;
	/** A load keeps paging back until it has this many drives, or MAX_ROUNDS windows. */
	const FILL = 12;
	const MAX_ROUNDS = 6;

	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	/**
	 * `focus` against the device it was given with, until its row is looked for;
	 * undefined until the first device is listed.
	 */
	let pending: { key: string; at: number } | null | undefined = undefined;

	let timeline = $state<{ today: string; days: [string, number][] } | null>(null);
	// The strip's range and the page's date controls are one: the Dates are the truth
	// (a preset's exact instants must survive for it to stay marked), the strip's
	// local-day labels are read from them and write whole days back.
	const from = $derived(isoLocal(t_start));
	const to = $derived(isoLocal(t_end));
	const setFrom = (day: string) => (t_start = new Date(localMidnight(day)));
	const setTo = (day: string) => (t_end = endOfDay(new Date(localMidnight(day))));

	let drives = $state<Drive[]>([]);
	/** Upper bound (epoch ms) of what is not loaded yet. */
	let cursor = 0;
	let done = $state(false);
	let loading = $state(false);
	let err = $state<string | null>(null);
	/** The focus (epoch ms) that no listed drive holds, until a row opens or the range changes. */
	let missed = $state<number | null>(null);
	let gen = 0;
	let root = $state<HTMLDivElement>();

	const activeDays = $derived(timeline?.days.map(([d]) => d) ?? []);
	/** The listed window's ends, epoch ms: the page's range, else the strip's days. */
	const lo = $derived(range ? range.from : from ? localMidnight(from) : null);
	const hi = $derived(range ? range.to : to ? localMidnight(shiftDay(to, 1)) : null);

	// The device changed: its history, then a range ending at its last active day,
	// or on the focus's day once.
	$effect(() => {
		const key = device;
		if (!key) return;
		if (pending === undefined) {
			const at = untrack(() => focus);
			pending = at != null ? { key, at } : null;
		}
		timeline = null;
		drives = [];
		missed = null;
		void (async () => {
			try {
				const qs = new URLSearchParams({ device: key, tz });
				const res = await fetch(`/api/drives/timeline?${qs}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const tl = await res.json();
				if (key !== device) return;
				const last = tl.days.length ? tl.days[tl.days.length - 1][0] : tl.today;
				const end = pending?.key === key ? isoLocal(new Date(pending.at)) : last;
				setTo(end);
				setFrom(shiftDay(end, 1 - WINDOW_D));
				timeline = tl;
			} catch (e) {
				err = e instanceof Error ? e.message : String(e);
			}
		})();
	});

	// The range changed: start the list again from its newest end.
	$effect(() => {
		if (!timeline || lo === null || hi === null || !device) return;
		// A device that is gone keeps the rows it has.
		if (get(goneDevices).has(device)) return;
		gen++;
		drives = [];
		if (untrack(() => open) !== null || untrack(() => missed) !== null) onopen?.(null);
		missed = null;
		err = null;
		cursor = hi;
		done = false;
		loading = false;
		untrack(() => void loadMore());
	});

	/**
	 * Pages back from `cursor` one window at a time. Each window ends at the next
	 * day the timeline shows activity on, so an idle month costs no requests.
	 */
	async function loadMore(): Promise<void> {
		if (loading || done || !device || !timeline || lo === null || get(goneDevices).has(device))
			return;
		const my = ++gen;
		loading = true;
		const start = lo;
		let got = 0;
		try {
			for (let round = 0; round < MAX_ROUNDS && got < FILL; round++) {
				const day = activeDays.findLast(
					(d) => localMidnight(shiftDay(d, 1)) > start && localMidnight(d) < cursor
				);
				if (!day || cursor <= start) {
					done = true;
					break;
				}
				const winTo = Math.min(cursor, localMidnight(shiftDay(day, 1)));
				const winFrom = Math.max(start, localMidnight(shiftDay(day, 1 - WINDOW_D)));
				const qs = new URLSearchParams({
					device,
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
		// The focus, once the range it set has loaded: the row holding it, or none
		// (said in the list, not by dropping the window the host holds).
		const focusRow = my === gen && pending?.key === device ? rowAt(drives, pending.at) : null;
		if (my === gen && pending) {
			if (focusRow || err) onopen?.(focusRow ?? null);
			else missed = pending.at;
			pending = null;
		}
		await tick();
		if (focusRow) root?.querySelector('.row.open')?.scrollIntoView({ block: 'nearest' });
	}

	$effect(() => {
		if (open !== null) missed = null;
	});
	$effect(() => {
		const s = { drives, done, loading, err, more: loadMore };
		untrack(() => onstate?.(s));
	});
	const totalM = $derived(drives.reduce((a, d) => a + d.distanceM, 0));
	const totalS = $derived(drives.reduce((a, d) => a + d.durationS, 0));
</script>

<div class="drive-list" bind:this={root}>
	{#if !range}
		<section class="card range">
			{#if timeline}
				<DriveTimeline
					days={timeline.days}
					today={timeline.today}
					bind:from={() => from, setFrom}
					bind:to={() => to, setTo}
				/>
			{:else if device}
				<p class="muted">Loading the device's history…</p>
			{/if}
		</section>
	{/if}

	<section class="card">
		<div class="card-head" class:named={!!name}>
			<h3>
				drives{#if name}<span class="dev">{` · ${name}`}</span>{/if}
			</h3>
			<span class="muted">
				{drives.length}{done ? '' : '+'}
				{drives.length === 1 ? 'drive' : 'drives'} · {fmtDistance(totalM)} · {fmtDuration(totalS)}
				{#if !done}· loaded so far{/if}
			</span>
		</div>
		{#if missed !== null}
			<p class="muted">No drive holds {whenLabel(missed, isoLocal(new Date()))}.</p>
		{/if}
		<DriveRows {drives} isOpen={(d) => open === d.startedAt} {onselect} {detail} {marks} />
		{#if !drives.length && done && !loading && missed === null}<p class="muted">
				No drives in this range.
			</p>{/if}
		<LoadSentinel
			load={loadMore}
			allowed={!loading && !done && !err && !!timeline}
			{loading}
			{err}
			label={!done && timeline ? 'Load older drives' : null}
		>
			{#if done && drives.length && lo !== null && hi !== null}
				<span class="muted"
					>No more drives between {fullDate(isoLocal(new Date(lo)))} and {fullDate(
						isoLocal(new Date(hi - 1))
					)}.</span
				>
			{/if}
		</LoadSentinel>
	</section>
</div>

<style>
	.drive-list {
		display: flex;
		flex-direction: column;
		gap: 14px;
		container-type: inline-size;
	}
	.card {
		min-width: 0;
	}
	.range {
		display: flex;
		flex-direction: column;
		gap: 8px;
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
		color: var(--km-text-muted);
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
	}
	h3 .dev {
		text-transform: none;
	}
	/* Over the rows, edge to edge: the side panel's own surface (SidebarLayout .panel-container). */
	.card-head.named {
		flex-wrap: wrap;
		position: sticky;
		top: 0;
		z-index: 1;
		margin: 0 calc(-1 * var(--drive-bleed, 0px)) 8px;
		padding: 6px var(--drive-bleed, 0px);
		background: var(--km-surface-sunk);
	}
	.muted {
		color: var(--km-text-faint-2);
		font-size: 12px;
	}
</style>
