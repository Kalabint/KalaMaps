<!--
  Places: where the user's devices stay, found from the stays between drives. A
  found place carries a suggested name; nothing is named without a tap, since
  names go into share links and pictures. The list of named places lives here.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { DATE_FLOOR } from '$lib/components/KmDateInput.svelte';
	import { dateText, shortDate } from '$lib/utils/dateLabels';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import InsightsFrame from '$lib/components/insights/InsightsFrame.svelte';
	import PlacesOverview from '$lib/components/insights/PlacesOverview.svelte';
	import {
		INSIGHTS_TOOLS,
		rememberInsightsTool,
		insightsMenuRequest
	} from '$lib/components/insights/tools';
	import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import {
		figuresOf,
		findPlaces,
		homeAndWork,
		JOIN_M,
		lastYear,
		stayOfRow,
		worthListing,
		type FoundPlace,
		type PlaceFigures,
		type PlaceStay,
		type StayRow
	} from '$lib/shared/foundPlaces';
	import { fmtStay } from '$lib/shared/stays';
	import {
		dismissSpot,
		loadDismissed,
		placeSheet,
		places,
		removePlaces,
		restoreSpots,
		savePlaces
	} from '$lib/stores/places';
	import { selectedDevices } from '$lib/stores/devices';
	import { startSelection } from '$lib/utils/deviceLooks';
	import { showDisabledDevices } from '$lib/stores/ui';
	import type { SessionUser } from '$lib/types';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import { placeNaming } from '$lib/utils/placeNaming';
	import type { Suggestion } from '$lib/utils/placeSuggest';
	import { PLACE_ICONS, type DismissedPlace, type PlaceInput } from '$lib/utils/places';
	import { tripHref } from '$lib/utils/urlState';
	import type { FrontendDevice } from '../../layout-helpers';

	let {
		data
	}: {
		data: {
			authorizedDevices?: FrontendDevice[];
			serverNames?: Record<string, string>;
			user?: SessionUser;
		};
	} = $props();

	const TOOL = INSIGHTS_TOOLS.find((t) => t.href === '/insights/places')!;
	/** Requests for stays at once; each holds two statements of the pool. */
	const AT_ONCE = 3;
	/** The least time between two hand-overs of answers to the page. */
	const HAND_OVER_MS = 1000;

	let menuOpen = $state(false);
	let isMobile = $state(false);
	let insetLeft = $state(0);
	let insetBottom = $state(0);
	if (browser) rememberInsightsTool(TOOL.href);
	$effect(() => {
		if (browser && $insightsMenuRequest > 0) {
			menuOpen = !menuOpen;
			insightsMenuRequest.set(0);
		}
	});

	// ── Devices and range ────────────────────────────────────────────────────

	const prefs = $derived(data.user?.prefs ?? USER_PREFS_DEFAULTS);
	const all = $derived(data.authorizedDevices ?? []);
	const listing = $derived(listDevices(all, prefs, $showDisabledDevices));
	const refOf = (d: FrontendDevice): DeviceRef => ({ serverId: d.serverId, deviceId: d.id });
	const names = $derived(new Map(all.map((d) => [deviceRefKey(refOf(d)), d.name])));
	/** The selected devices of this user, by key. */
	const keys = $derived($selectedDevices.map(deviceRefKey).filter((k) => names.has(k)));
	let devicesOpen = $state(false);

	const [from, to] = lastYear(new Date());
	let t_start = $state.raw(from);
	let t_end = $state.raw(to);
	const rangeKey = (a: Date, b: Date) => `${a.toISOString()}|${b.toISOString()}`;
	/** The range the list is of: the last possible one, while dates are being typed. */
	let span = $state(rangeKey(from, to));
	$effect(() => {
		if (t_start >= DATE_FLOOR && t_start < t_end) span = rangeKey(t_start, t_end);
	});

	function pickDevice(ref: DeviceRef): void {
		selectedDevices.setAll([ref]);
		devicesOpen = false;
	}

	// ── Stays ────────────────────────────────────────────────────────────────

	/** Stays by device key, of `span`; null: the read failed. Deselected devices stay. */
	let read = $state.raw(new Map<string, PlaceStay[] | null>());
	let dismissed = $state.raw<DismissedPlace[]>([]);
	/** The dismissed ones are read: without them "Save all" would name them. */
	let ready = $state(false);
	let listFailed = $state('');

	onMount(() => {
		// A selection made on another page stays.
		if (!$selectedDevices.length)
			selectedDevices.seedOnce(
				startSelection(all, prefs.deviceLooks, null),
				all.some((d) => !d.disabled)
			);
		devicesOpen = !$selectedDevices.length;
		loadDismissed().then(
			(gone) => {
				dismissed = gone;
				ready = true;
			},
			() => (listFailed = 'The dismissed places could not be loaded.')
		);
	});

	/** Aborted when the range changes: its requests are of no use any more. */
	let reads = new AbortController();
	/** The devices asked for and not yet answered. */
	const flying = new Set<string>();

	// Every hand-over computes all places again, so answers gather for a while.
	const waiting = new Map<string, PlaceStay[] | null>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let handedAt = 0;

	function handOver(): void {
		clearTimeout(timer);
		timer = undefined;
		handedAt = Date.now();
		read = new Map([...read, ...waiting]);
		waiting.clear();
	}

	/** Takes one device's answer: at once when the page is due one or it is the last. */
	function arrived(key: string, stays: PlaceStay[] | null): void {
		waiting.set(key, stays);
		const wait = handedAt + HAND_OVER_MS - Date.now();
		if (wait <= 0 || keys.every((k) => read.has(k) || waiting.has(k))) handOver();
		else timer ??= setTimeout(handOver, wait);
	}

	/** What a range that is left still held must not reach the next one. */
	function drop(): void {
		clearTimeout(timer);
		timer = undefined;
		handedAt = 0;
		waiting.clear();
		flying.clear();
	}

	async function readOne(key: string): Promise<void> {
		const { signal } = reads;
		const [from, to] = span.split('|');
		flying.add(key);
		let stays: PlaceStay[] | null = null;
		try {
			const q = new URLSearchParams({ device: key, from, to });
			const res = await fetch(`/api/places/stays?${q}`, { signal });
			if (res.ok) {
				const body: { stays: StayRow[] } = await res.json();
				stays = body.stays.map((r) => stayOfRow(key, r));
			}
		} catch {
			// Listed as failed below.
		}
		if (signal.aborted) return;
		flying.delete(key);
		arrived(key, stays);
		fill();
	}

	/** Asks for the selected devices not yet read, AT_ONCE at a time; one that fails leaves the rest. */
	function fill(): void {
		for (const key of keys) {
			if (flying.size >= AT_ONCE) return;
			if (!flying.has(key) && !waiting.has(key) && !read.has(key)) void readOne(key);
		}
	}

	$effect(() => {
		void span;
		const ctl = new AbortController();
		reads = ctl;
		read = new Map();
		return () => {
			ctl.abort();
			drop();
		};
	});

	$effect(() => {
		void span;
		void keys;
		if (ready) untrack(fill);
	});

	function retry(): void {
		const left = new Map(read);
		for (const key of broken) left.delete(key);
		read = left;
		fill();
	}

	const readCount = $derived(keys.filter((k) => read.has(k)).length);
	const done = $derived(ready && readCount === keys.length);
	/** The devices whose read failed. */
	const broken = $derived(keys.filter((k) => read.get(k) === null));

	// ── Places ───────────────────────────────────────────────────────────────

	const found = $derived(
		findPlaces(
			keys.flatMap((k) => read.get(k) ?? []),
			$places,
			dismissed
		)
	);
	const words = $derived(homeAndWork(found, names));

	interface Row extends PlaceFigures {
		p: FoundPlace;
		stays: PlaceStay[];
	}
	// Nothing selected: not the named places either.
	const rows = $derived(
		(keys.length ? found : [])
			.map((p): Row => ({ p, stays: p.stays, ...figuresOf(p.stays) }))
			.filter((r) => r.p.place || r.visits)
			.sort((a, b) => (b.totalS ?? -1) - (a.totalS ?? -1) || b.visits - a.visits)
	);
	/** Where the time is spent; the list adds the named ones. */
	const top = $derived(worthListing(rows));
	const inList = (r: Row) => !!r.p.place || top.has(r);
	// A dismissed one counts towards the totals above and is shown nowhere.
	const offered = $derived(rows.filter((r) => !r.p.dismissed));
	const listed = $derived(offered.filter(inList));
	const folded = $derived(offered.filter((r) => !inList(r)));
	let unfolded = $state(false);
	const shown = $derived(unfolded ? [...listed, ...folded] : listed);

	// ── Names ────────────────────────────────────────────────────────────────

	const { tileNames, chosen, ask, optionsOf, suggestion, sheetFor } = placeNaming(() => words);

	/** Asks for a row's names once it is on screen: the fold can hold hundreds. */
	function onScreen(node: HTMLElement, p: FoundPlace) {
		const io = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) void ask(p);
		});
		io.observe(node);
		return { destroy: () => io.disconnect() };
	}

	const input = (p: FoundPlace, s: Suggestion): PlaceInput => ({
		name: s.name,
		icon: s.icon,
		lat: p.lat,
		lon: p.lon,
		radiusM: p.radiusM
	});
	/** The rows "Save all" names: of the list, unnamed, and not known to have no name. */
	const open = $derived(
		listed.filter((r) => !r.p.place && (words.has(r.p.key) || tileNames.get(r.p.key)?.length !== 0))
	);
	const suggesting = $derived(shown.some((r) => !r.p.place && suggestion(r.p)));

	/** The request under way; only naming is announced by the bar's button. */
	let busy = $state<'save' | 'other' | null>(null);
	let err = $state('');
	/** What the last tap did, to take back. */
	let last = $state.raw<{ did: 'Saved' | 'Dismissed'; ids: number[] } | null>(null);

	const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

	async function save(inputs: PlaceInput[]): Promise<void> {
		busy = 'save';
		err = '';
		const r = await savePlaces(inputs);
		last = r.ids.length ? { did: 'Saved', ids: r.ids } : null;
		err = r.error ?? '';
		busy = null;
	}

	/** Names every row of the list, also those never on screen, then saves what got one. */
	async function saveAll(): Promise<void> {
		busy = 'save';
		const all = open.map((r) => r.p);
		// One after the other: a tile request's time limit starts when it is made.
		for (const p of all) await ask(p);
		await save(
			all.flatMap((p) => {
				const s = suggestion(p);
				return s ? [input(p, s)] : [];
			})
		);
	}

	async function dismiss(p: FoundPlace): Promise<void> {
		busy = 'other';
		err = '';
		try {
			// Later stays end up to JOIN_M off the middle and would else be a new spot.
			const made = await dismissSpot({ ...p, radiusM: Math.max(p.radiusM, JOIN_M) });
			dismissed = [...dismissed, made];
			last = { did: 'Dismissed', ids: [made.id] };
			if (picked?.key === p.key) picked = null;
		} catch (e) {
			err = why(e);
		}
		busy = null;
	}

	async function undo(): Promise<void> {
		if (!last) return;
		const { did, ids } = last;
		busy = 'other';
		err = '';
		try {
			if (did === 'Saved') await removePlaces(ids);
			else {
				await restoreSpots(ids);
				dismissed = dismissed.filter((d) => !ids.includes(d.id));
			}
			last = null;
		} catch (e) {
			err = why(e);
		}
		busy = null;
	}

	// ── Picking ──────────────────────────────────────────────────────────────

	let picked = $state.raw<{ key: string; lat: number; lon: number } | null>(null);
	let list: HTMLElement | undefined = $state();
	const choice = $derived(`${span}|${keys.join()}`);
	$effect(() => {
		void choice;
		picked = null;
	});

	function pick(p: FoundPlace): void {
		picked = picked?.key === p.key ? null : { key: p.key, lat: p.lat, lon: p.lon };
	}

	function pickOnMap(key: string): void {
		const r = rows.find((row) => row.p.key === key);
		if (!r) return;
		picked = { key, lat: r.p.lat, lon: r.p.lon };
		requestAnimationFrame(() =>
			list?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' })
		);
	}

	/** The newest drive that ended at the place, on the Drives page. */
	function lastDrive(stays: readonly PlaceStay[]): string | null {
		let last: PlaceStay | null = null;
		for (const s of stays)
			if (s.drive !== null && s.arrived !== null && s.arrived > (last?.arrived ?? 0)) last = s;
		const ref = last && parseDeviceRefKey(last.device);
		return ref
			? tripHref('/insights/drives', { ...ref, from: last!.drive!, to: last!.arrived! })
			: null;
	}

	const day = (ms: number) =>
		new Date(ms).getFullYear() === new Date().getFullYear() ? shortDate(ms) : dateText(ms);
	const figures = (r: Row) =>
		r.visits
			? [
					r.visits === 1 ? '1 visit' : `${r.visits} visits`,
					r.totalS !== null && fmtStay(r.totalS),
					r.last !== null && `last ${day(r.last)}`
				]
					.filter(Boolean)
					.join(' · ')
			: 'No visit in this range';
</script>

<svelte:head>
	<title>KalaMaps - Insights · Places</title>
</svelte:head>

<InsightsFrame current={TOOL.href} bind:menuOpen bind:isMobile bind:insetLeft bind:insetBottom />

<main class="places" style:left="{insetLeft}px" style:bottom="{insetBottom}px">
	<div class="column km-scroll">
		<!-- Inert while a tap is saved: "Save all" names from the list it started with. -->
		<div class="head" inert={!!busy}>
			<DevicePanel
				devices={listing.devices}
				serverNames={data.serverNames ?? {}}
				{prefs}
				disabledCount={listing.disabledCount}
				bind:t_start
				bind:t_end
				onpick={pickDevice}
				bind:open={devicesOpen}
			/>
		</div>

		<div class="list km-scroll" bind:this={list}>
			{#if listFailed}
				<p class="quiet" role="alert">{listFailed}</p>
			{:else if !keys.length}
				<p class="quiet">No device selected.</p>
			{:else if !done}
				<p class="quiet">
					{ready ? `Reading ${readCount} of ${keys.length} devices…` : 'Loading…'}
				</p>
			{:else if !rows.length && !broken.length}
				<p class="quiet">No places yet. They appear once a device has stayed somewhere.</p>
			{/if}
			{#each broken as key (key)}
				<p class="quiet" role="alert">{names.get(key)} could not be read.</p>
			{/each}
			{#if broken.length}
				<button type="button" class="retry" onclick={retry}>
					<span class="material-icons">refresh</span>Try again
				</button>
			{/if}
			{#if suggesting}
				<p class="quiet">Names in italics are suggestions.</p>
			{/if}

			<ul>
				{#each shown as r (r.p.key)}
					{@const s = r.p.place ? undefined : suggestion(r.p)}
					{@const open = picked?.key === r.p.key}
					<li data-key={r.p.key} class:open use:onScreen={r.p}>
						<div class="row">
							<button type="button" class="main" aria-expanded={open} onclick={() => pick(r.p)}>
								<span class="material-icons">
									{PLACE_ICONS[r.p.place?.icon ?? s?.icon ?? 'place']}
								</span>
								<span class="text">
									{#if r.p.place}
										<span class="name">{r.p.place.name}</span>
									{:else if s}
										<span class="name guess">{s.name}</span>
									{:else}
										<span class="name none">No name yet</span>
									{/if}
									<span class="figures">{figures(r)}</span>
								</span>
							</button>
							{#if s}
								<button
									type="button"
									class="act take"
									disabled={!!busy}
									title="Name it {s.name}"
									aria-label="Name it {s.name}"
									onclick={() => void save([input(r.p, s)])}
								>
									<span class="material-icons">check</span>
								</button>
							{/if}
							{#if !r.p.place}
								<button
									type="button"
									class="act"
									disabled={!!busy}
									title="Dismiss"
									aria-label={s ? `Dismiss ${s.name}` : 'Dismiss'}
									onclick={() => void dismiss(r.p)}
								>
									<span class="material-icons">close</span>
								</button>
							{/if}
							<button
								type="button"
								class="act"
								title={r.p.place ? 'Edit' : 'Name it yourself'}
								aria-label={r.p.place ? `Edit ${r.p.place.name}` : 'Name it yourself'}
								onclick={() => placeSheet.set(sheetFor(r.p))}
							>
								<span class="material-icons">edit</span>
							</button>
						</div>
						{#if open}
							{@const options = r.p.place ? [] : optionsOf(r.p)}
							{@const href = lastDrive(r.stays)}
							<div class="more">
								{#if options.length > 1}
									{#each options as o (o.name)}
										<button
											type="button"
											class="chip"
											aria-pressed={o.name === s?.name}
											onclick={() => chosen.set(r.p.key, o.name)}>{o.name}</button
										>
									{/each}
								{/if}
								{#if href}<a {href}>Last drive there</a>{/if}
							</div>
						{/if}
					</li>
				{/each}
			</ul>
			{#if folded.length}
				<button type="button" class="fold" onclick={() => (unfolded = !unfolded)}>
					<span class="material-icons">{unfolded ? 'expand_less' : 'expand_more'}</span>
					{folded.length} more {folded.length === 1 ? 'place' : 'places'}
				</button>
			{/if}
		</div>
	</div>

	<div class="map">
		<PlacesOverview
			dots={shown.map((r) => ({
				key: r.p.key,
				lat: r.p.lat,
				lon: r.p.lon,
				named: !!r.p.place,
				main: top.has(r),
				totalS: r.totalS
			}))}
			{picked}
			fitKey="{choice}|{done}"
			onpick={pickOnMap}
		/>
	</div>

	{#if (done && open.length) || busy === 'save' || last || err}
		<div class="bar">
			{#if err}<p role="alert">{err}</p>{/if}
			{#if last}
				<span>{last.did} {last.ids.length === 1 ? '1 place' : `${last.ids.length} places`}</span>
				<button type="button" disabled={!!busy} onclick={() => void undo()}>Undo</button>
			{/if}
			{#if busy === 'save' || (done && open.length)}
				<button type="button" class="go" disabled={!!busy} onclick={() => void saveAll()}>
					{busy === 'save'
						? 'Saving…'
						: open.length === 1
							? 'Save 1 place'
							: `Save all ${open.length} places`}
				</button>
			{/if}
		</div>
	{/if}
</main>

<style>
	.places {
		position: absolute;
		top: 0;
		right: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		/* The list keeps three rows on a small phone; the map gives way. */
		grid-template-rows: auto minmax(0, 34%) minmax(12rem, 1fr) auto;
		grid-template-areas: 'head' 'map' 'list' 'bar';
		background: var(--km-surface-deep);
		color: var(--km-text);
	}
	.column {
		display: contents;
	}
	.head {
		grid-area: head;
		background: var(--km-surface-sunk);
	}
	.head[inert] {
		opacity: 0.5;
	}
	.map {
		grid-area: map;
		min-height: 0;
	}
	.list {
		grid-area: list;
		overflow-y: auto;
		min-height: 0;
	}
	/* The device list or the dates unfolded: they take the column, as Replay's steps. */
	.places:has(.head :global([aria-expanded='true'])) {
		grid-template-rows: minmax(0, 1fr) auto;
		grid-template-areas: 'column' 'bar';
	}
	.places:has(.head :global([aria-expanded='true'])) .column {
		display: block;
		grid-area: column;
		min-height: 0;
		overflow-y: auto;
	}
	.places:has(.head :global([aria-expanded='true'])) .list {
		overflow: visible;
	}
	.places:has(.head :global([aria-expanded='true'])) .map {
		display: none;
	}
	@media (min-width: 1024px) {
		.places,
		.places:has(.head :global([aria-expanded='true'])) {
			grid-template-columns: 420px minmax(0, 1fr);
			grid-template-rows: minmax(0, 1fr) auto;
			grid-template-areas: 'column map' 'bar map';
		}
		.column,
		.places:has(.head :global([aria-expanded='true'])) .column {
			display: flex;
			flex-direction: column;
			grid-area: column;
			min-height: 0;
		}
		.head {
			flex: none;
		}
		.list {
			flex: 1;
		}
		.places:has(.head :global([aria-expanded='true'])) .list {
			flex: none;
		}
		.places:has(.head :global([aria-expanded='true'])) .map {
			display: block;
		}
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		border-bottom: 1px solid var(--km-divider-soft);
	}
	li.open {
		background: var(--km-surface);
	}
	.row {
		display: flex;
		align-items: center;
		padding-right: 4px;
	}
	.main {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: 10px;
		min-height: 52px;
		padding: 6px 6px 6px 10px;
		text-align: left;
	}
	:where(.list, .bar) button {
		background: none;
		border: none;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.name,
	.figures {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.name {
		font-size: 14px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.guess,
	.none {
		font-weight: 500;
		font-style: italic;
		color: var(--km-accent);
	}
	.none {
		color: var(--km-text-muted);
	}
	.figures,
	.quiet {
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.quiet {
		margin: 0;
		padding: 8px 12px;
	}
	.act {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 40px;
		height: 44px;
		color: var(--km-text-muted);
	}
	.take {
		color: var(--km-accent);
	}
	.more {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 0 10px 8px 44px;
		font-size: 13px;
	}
	.chip {
		max-width: 100%;
		min-height: 32px;
		padding: 0 10px;
		border: 1px solid var(--km-border-strong);
		border-radius: 16px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.chip[aria-pressed='true'] {
		border-color: var(--km-accent);
		color: var(--km-accent);
	}
	.more a {
		color: var(--km-accent);
	}
	.retry,
	.fold {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-height: 44px;
		padding: 0 10px;
		color: var(--km-text-muted);
		font-size: 13px;
	}
	.bar {
		grid-area: bar;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		padding: 6px 10px;
		border-top: 1px solid var(--km-divider-soft);
		background: var(--km-surface-sunk);
		font-size: 13px;
	}
	.bar p {
		width: 100%;
		margin: 0;
		color: var(--km-danger);
	}
	.bar span {
		margin-right: auto;
	}
	.bar button {
		min-height: 40px;
		padding: 0 14px;
		border: 1px solid var(--km-border-strong);
		border-radius: 20px;
		font-weight: 600;
	}
	.bar .go {
		background: var(--km-accent);
		border-color: var(--km-accent);
		color: var(--km-on-accent);
	}
</style>
