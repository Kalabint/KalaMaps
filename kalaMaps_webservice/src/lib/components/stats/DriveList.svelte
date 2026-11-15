<!--
  One device's drives: its timeline strip picks a day range, or the page hands
  one in (range), and the range's drives list newest first in day groups, the
  next windows loading as the list scrolls. What a row does is the page's
  (onselect), and so is what shows under the open row (detail): Drives opens
  the drive's detail, Replay loads it.
-->
<script lang="ts" module>
	export interface Drive {
		day: string;
		startedAt: number;
		endedAt: number;
		durationS: number;
		distanceM: number;
		maxKmh: number;
		cut: boolean;
	}

	const DAY_MS = 86_400_000;

	/** A day label shifted by n days (label arithmetic, so DST cannot skew it). */
	export const shiftDay = (day: string, n: number) =>
		new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

	/** Consecutive drives of one day, with the day's metres and seconds. */
	export function dayGroups(drives: readonly Drive[]) {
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
	}

	/** Distance over duration, km/h; null for a drive with no duration. */
	export const avgKmh = (d: Drive) =>
		d.durationS > 0 ? Math.round(d.distanceM / 1000 / (d.durationS / 3600)) : null;
</script>

<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import { browser } from '$app/environment';
	import DriveTimeline from '$lib/components/stats/DriveTimeline.svelte';
	import { rowAt } from '$lib/utils/urlState';
	import { localMidnight } from '$lib/utils/pulseCurves';
	import { clockAt, fullDate, isoLocal, longDay } from '$lib/utils/dateLabels';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';

	let {
		device,
		name = null,
		range = null,
		open = null,
		focus = null,
		onselect,
		onopen,
		detail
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
		 * holding it once that range's first load is in.
		 */
		focus?: number | null;
		/** A row was clicked. */
		onselect: (d: Drive) => void;
		/** The list's own: focus's row (null: none), and null when a new range drops the open row. */
		onopen?: (d: Drive | null) => void;
		detail?: Snippet<[Drive]>;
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
	let from = $state('');
	let to = $state('');

	let drives = $state<Drive[]>([]);
	/** Upper bound (epoch ms) of what is not loaded yet. */
	let cursor = 0;
	let done = $state(false);
	let loading = $state(false);
	let err = $state<string | null>(null);
	let gen = 0;
	let root = $state<HTMLDivElement>();
	let sentinel = $state<HTMLDivElement>();
	let io: IntersectionObserver | null = null;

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
		void (async () => {
			try {
				const qs = new URLSearchParams({ device: key, tz });
				const res = await fetch(`/api/drives/timeline?${qs}`);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const tl = await res.json();
				if (key !== device) return;
				const last = tl.days.length ? tl.days[tl.days.length - 1][0] : tl.today;
				const end = pending?.key === key ? isoLocal(new Date(pending.at)) : last;
				to = end;
				from = shiftDay(end, 1 - WINDOW_D);
				timeline = tl;
			} catch (e) {
				err = e instanceof Error ? e.message : String(e);
			}
		})();
	});

	// The range changed: start the list again from its newest end.
	$effect(() => {
		if (!timeline || lo === null || hi === null || !device) return;
		gen++;
		drives = [];
		if (untrack(() => open) !== null) onopen?.(null);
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
		if (loading || done || !device || !timeline || lo === null) return;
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
		// The focus, once the range it set has loaded: the row holding it, or none.
		const focusRow = my === gen && pending?.key === device ? rowAt(drives, pending.at) : null;
		if (my === gen && pending) {
			pending = null;
			onopen?.(focusRow ?? null);
		}
		await tick();
		if (focusRow) root?.querySelector('.row.open')?.scrollIntoView({ block: 'nearest' });
		// The observer only fires on a change: a list shorter than its scroller
		// leaves the sentinel in view, and observing it again reports whether it is.
		if (my === gen && !done && !err && sentinel && io) {
			io.unobserve(sentinel);
			io.observe(sentinel);
		}
	}

	// Lazy loading: the sentinel under the list asks for the next windows.
	$effect(() => {
		if (!sentinel) return;
		const o = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) void loadMore();
		});
		o.observe(sentinel);
		io = o;
		return () => {
			o.disconnect();
			io = null;
		};
	});

	const groups = $derived(dayGroups(drives));
	const totalM = $derived(drives.reduce((a, d) => a + d.distanceM, 0));
	const totalS = $derived(drives.reduce((a, d) => a + d.durationS, 0));
</script>

<div class="drive-list" bind:this={root}>
	{#if !range}
		<section class="card">
			{#if timeline}
				<DriveTimeline days={timeline.days} today={timeline.today} bind:from bind:to />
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
		{#each groups as g (g.day)}
			<div class="day">
				<span>{longDay(g.day)}</span>
				<span class="muted">{g.drives.length} · {fmtDistance(g.m)} · {fmtDuration(g.s)}</span>
			</div>
			{#each g.drives as d (d.startedAt)}
				<button class="row" class:open={open === d.startedAt} onclick={() => onselect(d)}>
					<span class="when">{clockAt(d.startedAt)}–{clockAt(d.endedAt)}{d.cut ? '+' : ''}</span>
					<span>{fmtDuration(d.durationS)}</span>
					<span class="km">{fmtDistance(d.distanceM)}</span>
					<span class="muted">Ø {avgKmh(d) ?? '–'} · max {d.maxKmh} km/h</span>
				</button>
				{#if open === d.startedAt && detail}{@render detail(d)}{/if}
			{/each}
		{:else}
			{#if done && !loading}<p class="muted">No drives in this range.</p>{/if}
		{/each}
		<div bind:this={sentinel} class="sentinel">
			{#if loading}<span class="spinner"></span>{:else if err}<span class="err">{err}</span>
			{:else if !done && timeline}
				<button class="more" onclick={() => loadMore()}>Load older drives</button>
			{:else if done && drives.length && lo !== null && hi !== null}
				<span class="muted"
					>No more drives between {fullDate(isoLocal(new Date(lo)))} and {fullDate(
						isoLocal(new Date(hi - 1))
					)}.</span
				>
			{/if}
		</div>
	</section>
</div>

<style>
	.drive-list {
		display: flex;
		flex-direction: column;
		gap: 14px;
		container-type: inline-size;
	}
	.err {
		color: #f87171;
		font-size: 12px;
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
	h3 .dev {
		text-transform: none;
	}
	/* Over the card's padding and rows: the card's own surface, edge to edge. */
	.card-head.named {
		flex-wrap: wrap;
		position: sticky;
		top: 0;
		z-index: 1;
		margin: -12px -14px 8px;
		padding: 12px 14px 6px;
		background: #222;
		border-radius: 10px 10px 0 0;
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
	.row {
		display: grid;
		grid-template-columns: 12.5em 5em 5.5em 1fr;
		align-items: baseline;
		gap: 8px;
		width: 100%;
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
	.row:hover,
	.row.open {
		background: #2b2b2b;
	}
	.row.open {
		box-shadow: inset 3px 0 #3b82f6;
	}
	.when {
		white-space: nowrap;
	}
	.km {
		font-weight: 600;
		color: #fff;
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
	/* The list's own width, not the screen's: Replay's side panel is a phone's width. */
	@container (max-width: 560px) {
		.row {
			grid-template-columns: auto auto 1fr;
			gap: 2px 10px;
		}
		.row .muted {
			grid-column: 1 / -1;
		}
	}
</style>
