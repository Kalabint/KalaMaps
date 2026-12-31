<!--
  Review: a month, a year or the whole record of one device. The ways as a picture fill the first
  screen, under them the figures against the period before, the days, the places
  and the hours. The address holds device and period.
-->
<script lang="ts">
	import {
		fullDate,
		isoLocal,
		monthWord,
		shortWeekdayDate,
		weekdayDate
	} from '$lib/utils/dateLabels';
	import { onMount, untrack } from 'svelte';
	import { writable } from 'svelte/store';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import InsightsFrame from '$lib/components/insights/InsightsFrame.svelte';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import PlaceTimes from '$lib/components/insights/PlaceTimes.svelte';
	import ReviewMap from '$lib/components/insights/ReviewMap.svelte';
	import PeriodControl from '$lib/components/insights/PeriodControl.svelte';
	import {
		INSIGHTS_TOOLS,
		rememberInsightsTool,
		insightsMenuRequest
	} from '$lib/components/insights/tools';
	import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import { startDevice, type PickerDevice } from '$lib/utils/deviceGroups';
	import { places } from '$lib/stores/places';
	import {
		dayAfter,
		daysBetween,
		parseReviewPeriod,
		periodBounds,
		periodKey,
		periodTitle,
		shiftPeriod,
		weekday,
		type ReviewData,
		type ReviewDrive,
		type ReviewPeriod
	} from '$lib/shared/review';
	import {
		MONTH_KNEE_M,
		calendarShade,
		dayShare,
		longestDayM,
		monthsOf,
		scaleMarks
	} from '$lib/picture/calendar';
	import { openShare, type PictureReview, type ReviewPages } from '$lib/share/open';
	import { recordableType } from '$lib/picture/record';
	import { framesOf, type Bounds, type Ways } from '$lib/picture/reviewTrack';
	import { loadReviewTrack, type ReviewTrackSource } from '$lib/picture/reviewLoad';
	import type { Rect, ZoomBracketRange } from '$lib/utils/follow/trackLod';
	import { turboColor } from '$lib/utils/colormap';
	import { placeAt } from '$lib/utils/places';
	import { fmtKm } from '$lib/utils/pulseCurves';
	import { fmtDuration } from '$lib/utils/route_eta.js';
	import type { FrontendDevice } from '../../layout-helpers';
	import { goneDevices } from '$lib/stores/devices';
	import { shownDevices } from '$lib/utils/deviceLooks';
	import { stillListed } from '$lib/utils/live/deviceList';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { USER_PREFS_DEFAULTS, type UserPrefs } from '$lib/userPrefs';
	import { tripHref, urlSlice } from '$lib/utils/urlState';

	let {
		data
	}: {
		data: {
			/** The zoom ranges of the track's tiers (trackLod). */
			layerConfig: ZoomBracketRange[];
			user?: { prefs?: UserPrefs };
			authorizedDevices?: FrontendDevice[];
			serverNames?: Record<string, string>;
		};
	} = $props();

	const HREF = '/insights/review';
	const TOOL = INSIGHTS_TOOLS.find((t) => t.href === HREF)!;
	const tripUrl = urlSlice('trip');
	// The `period` key of the range slice, here a month, a year or all (parseReviewPeriod).
	const periodUrl = urlSlice('range');
	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	const now = new Date();
	const thisMonth = { kind: 'month' as const, year: now.getFullYear(), month: now.getMonth() + 1 };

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

	let known = $state<PickerDevice[]>([]);
	let selected = $state<string | null>(null);
	const devices = $derived(stillListed(known, data.authorizedDevices, $goneDevices));
	/** The page's device is deleted or withdrawn: its review stays, nothing more is asked. */
	const gone = $derived(!!selected && $goneDevices.has(selected));
	const prefs = $derived(data.user?.prefs ?? USER_PREFS_DEFAULTS);
	const listing = $derived(listDevices(data.authorizedDevices ?? [], prefs, $showDisabledDevices));
	let devicesOpen = $state(false);
	function pickDevice(ref: DeviceRef): void {
		selected = deviceRefKey(ref);
		devicesOpen = false;
	}
	let noDevices = $state(false);
	let period = $state(parseReviewPeriod(periodUrl.read($page.url).period) ?? thisMonth);
	/** An answer and what it was asked for: it stays up until its successor is there. */
	interface Answer<T> {
		device: string;
		period: ReviewPeriod;
		key: string;
		data: T;
	}
	let figuresAnswer = $state.raw<Answer<ReviewData> | null>(null);
	let trackAnswer = $state.raw<Answer<ReviewTrackSource> | null>(null);
	/** The finer lines of what the map shows, and whose period they are. */
	let refined = $state.raw<({ key: string } & Ways) | null>(null);
	let failed = $state(false);
	let all = $state(false);
	/** The view set by hand, kept over periods: it is what they are compared in. */
	let hand = $state.raw<Bounds | null>(null);
	let headH = $state(0);
	let footH = $state(0);

	/** Fills the picker and names the device the page opens on. */
	function takeDevices(list: readonly FrontendDevice[]): string | null {
		const linked = tripUrl.read($page.url).device;
		const rows = list
			.map((d) => ({ ...d, key: deviceRefKey({ serverId: d.serverId, deviceId: d.id }) }))
			.filter((d) => !d.disabled || d.key === linked);
		known = rows.map(({ key, name, serverId, lastFixtime }) => ({
			key,
			name,
			serverId,
			serverName: data.serverNames?.[serverId],
			lastFixMs: lastFixtime ? Date.parse(lastFixtime) : null
		}));
		return startDevice(devices, linked, prefs.mainDevice);
	}

	onMount(async () => {
		// The page's load has listed the devices: the review is asked for beside the
		// fresh list, not after it.
		const early = takeDevices(data.authorizedDevices ?? []);
		selected = early;
		const res = await fetch('/api/devices');
		if (!res.ok && early) return;
		const fresh = takeDevices(
			shownDevices(res.ok ? await res.json() : [], tripUrl.read($page.url).device)
		);
		// A device picked in between stays.
		if (selected === early) selected = fresh;
		noDevices = !selected;
	});

	/** The instants a period's local days cover; "all" reaches back past any record. */
	function windowOf(p: ReviewPeriod): { from: Date; to: Date } {
		const { first, next } = periodBounds(p, { first: '2000-01-01', last: isoLocal(new Date()) });
		return {
			from: new Date(`${first}T00:00:00`),
			to: new Date(Date.parse(`${next}T00:00:00`) - 1)
		};
	}

	$effect(() => {
		const device = selected;
		const key = periodKey(period);
		if (!device || gone) return;
		untrack(() => {
			tripUrl.write({ device, from: null, to: null });
			periodUrl.write({ period: key });
		});
		const asked = { device, period, key: `${device}|${key}` };
		// Another device is a first load: nothing of the former one stands in for it.
		untrack(() => {
			if (figuresAnswer?.device !== device) figuresAnswer = null;
			if (trackAnswer?.device !== device) {
				trackAnswer = null;
				all = false;
				hand = null;
			}
		});
		const ctl = new AbortController();
		const q = new URLSearchParams({ device, period: key, tz });
		const get = async (path: string) => {
			const res = await fetch(`${path}?${q}`, { signal: ctl.signal });
			if (!res.ok) throw new Error(`${path} ${res.status}`);
			return res.json();
		};
		failed = false;
		const fail = () => {
			if (ctl.signal.aborted) return;
			// The other answer must not come back beside the message.
			ctl.abort();
			failed = true;
			figuresAnswer = null;
			trackAnswer = null;
		};
		get('/api/review').then((r: ReviewData) => {
			if (!ctl.signal.aborted) figuresAnswer = { ...asked, data: r };
		}, fail);
		loadReviewTrack({
			layers: data.layerConfig,
			ref: parseDeviceRefKey(device)!,
			...untrack(() => windowOf(asked.period)),
			signal: ctl.signal,
			onLines: (lines) => (refined = { key: asked.key, ...lines })
		}).then((source) => {
			if (ctl.signal.aborted) return;
			refined = null;
			trackAnswer = { ...asked, data: source };
			all = false;
		}, fail);
		return () => ctl.abort();
	});

	const wanted = $derived(`${selected}|${periodKey(period)}`);
	const review = $derived(figuresAnswer?.data ?? null);
	const ways = $derived(trackAnswer?.data.base.ways ?? null);
	const lines = $derived(refined && refined.key === trackAnswer?.key ? refined.ways : ways);
	/** Where the map's view goes for finer points; anew with each track. */
	const onview = $derived.by(() => {
		const source = trackAnswer?.data;
		return source && !gone ? (view: Rect, zoom: number) => source.show(view, zoom) : null;
	});
	/** What the figures on screen are about; the heading names the one asked for. */
	const shown = $derived(figuresAnswer?.period ?? period);
	const oldFigures = $derived(!!figuresAnswer && figuresAnswer.key !== wanted);
	const oldTrack = $derived(!!trackAnswer && trackAnswer.key !== wanted);

	/** Of the figures that belong to the lines on screen, or none yet. */
	const usual = $derived(
		figuresAnswer && figuresAnswer.key === trackAnswer?.key ? figuresAnswer.data.usualPlace : null
	);
	const frames = $derived(ways && framesOf(ways, trackAnswer!.data.base.starts, usual));
	// Where the whole track is hardly larger, show it whole: nothing to tap for.
	const further = $derived(!!frames?.main);
	const bounds = $derived(frames && ((!all && frames.main) || frames.all));
	const padding = $derived({ top: headH, bottom: footH });

	const f = $derived(review?.figures ?? null);
	const before = $derived(review?.before ?? null);
	// The user's own name for the place the review measures from.
	const usualName = $derived.by(() => {
		const at = review?.usualPlace;
		return at ? placeAt($places, at[1], at[0])?.name : undefined;
	});
	/** The record's days, once an answer about all of it is there. */
	const span = $derived(
		review?.period === 'all' ? { first: review.from, last: review.to } : undefined
	);
	const title = $derived(periodTitle(period, span));
	const shownTitle = $derived(periodTitle(shown, span));
	/** Dates of a record that runs over several years say which. */
	const overYears = $derived(!!review && review.from.slice(0, 4) !== review.to.slice(0, 4));
	const beforeTitle = $derived(
		periodTitle(shiftPeriod(shown, -1)).replace(
			shown.kind === 'month' && shown.month > 1 ? ` ${shown.year}` : '',
			''
		)
	);
	const dayName = (day: string) =>
		(overYears ? weekdayDate : shortWeekdayDate)(Date.parse(`${day}T12:00:00Z`), 'UTC');
	const driveDay = (d: ReviewDrive) => (overYears ? weekdayDate : shortWeekdayDate)(d.startedAt);
	const km = (m: number) => `${fmtKm(m / 1000)} km`;
	const driveHref = (d: ReviewDrive) => {
		const ref = parseDeviceRefKey(figuresAnswer?.device ?? '');
		return ref ? tripHref('/insights/drives', { ...ref, from: d.startedAt, to: d.endedAt }) : '';
	};

	/** "▲ 12 km" against the period before; nothing where either side is missing. */
	function change(
		now: number | null | undefined,
		then: number | null | undefined,
		fmt: (v: number) => string
	): string | null {
		if (now === null || now === undefined || then === null || then === undefined) return null;
		const d = now - then;
		if (fmt(Math.abs(d)) === fmt(0)) return `same as ${beforeTitle}`;
		return `${d > 0 ? '▲' : '▼'} ${fmt(Math.abs(d))} on ${beforeTitle}`;
	}

	interface Tile {
		label: string;
		value: string;
		note?: string;
		href?: string;
		diff: string | null;
	}
	const tiles = $derived.by((): Tile[] => {
		if (!f) return [];
		const count = (v: number) => String(v);
		const out: (Tile | false | null)[] = [
			{
				label: 'Distance',
				value: km(f.distanceM),
				diff: change(f.distanceM, before?.distanceM, km)
			},
			{ label: 'Drives', value: count(f.drives), diff: change(f.drives, before?.drives, count) },
			{
				label: 'On the move',
				value: fmtDuration(f.drivingS),
				diff: change(f.drivingS, before?.drivingS, fmtDuration)
			},
			{
				label: 'Days with drives',
				value: count(f.daysDriven),
				diff: change(f.daysDriven, before?.daysDriven, count)
			},
			f.longest && {
				label: 'Longest drive',
				value: km(f.longest.distanceM),
				note: driveDay(f.longest),
				href: driveHref(f.longest),
				diff: change(f.longest.distanceM, before?.longest?.distanceM, km)
			},
			f.farthestM !== null && {
				label: 'Furthest away',
				value: km(f.farthestM),
				note: `from ${usualName ?? 'the usual place'}`,
				diff: change(f.farthestM, before?.farthestM, km)
			},
			f.newCells !== null && {
				label: 'New ground',
				value: f.newCells.toLocaleString(),
				note: f.newCells === 1 ? 'new cell' : 'new cells',
				diff: change(f.newCells, before?.newCells, (v) => v.toLocaleString())
			},
			f.busiest && {
				label: 'Busiest day',
				value: km(f.busiest.distanceM),
				note: dayName(f.busiest.day),
				href: driveHref(f.busiest.first),
				diff: change(f.busiest.distanceM, before?.busiest?.distanceM, km)
			}
		];
		return out.filter((t): t is Tile => !!t);
	});

	// A period without a fix or a drive still has a device standing somewhere.
	const filled = $derived(!!f && (!!f.drives || !!review?.days.length || !!review?.stays.length));

	// ── Days ─────────────────────────────────────────────────────────────────

	/** The whole record: a row per year, a cell per month. */
	const record = $derived.by(() => {
		if (!review || shown.kind !== 'all') return null;
		const months = monthsOf(review.days, review.from, review.to);
		const max = Math.max(1000, ...months.map((o) => o.m));
		const cells = months.map((o) => {
			const t = o.drove ? calendarShade(dayShare(o.m, max, MONTH_KNEE_M)) : null;
			const name = monthWord(`${o.month}-01`, { long: true, year: true });
			return {
				month: o.month,
				rec: o.rec,
				future: o.month > review!.today.slice(0, 7),
				rgb: t === null ? null : turboColor(t).slice(0, 3).join(' '),
				title: `${name}: ${!o.rec ? 'no data' : o.drove ? km(o.m) : 'no drive'}`
			};
		});
		const years = Array.from({ length: cells.length / 12 }, (_, i) =>
			cells.slice(i * 12, i * 12 + 12)
		);
		return { years, max };
	});

	/** A month or a year opened from the days. */
	function open(kind: 'month' | 'year', year: number, month = 1) {
		if (!gone) period = { kind, year, month };
	}

	const calendar = $derived.by(() => {
		if (!review || shown.kind === 'all') return null;
		const days = daysBetween(review.from, dayAfter(review.to));
		const on = new Map(review.days.map(([day, m, first]) => [day, { m, first }]));
		const max = longestDayM(review.days);
		const cells = days.map((day) => {
			const d = on.get(day);
			const t = d?.first ? calendarShade(dayShare(d.m, max)) : null;
			return {
				day,
				n: Number(day.slice(8)),
				rec: !!d,
				future: day > review!.today,
				rgb: t === null ? null : turboColor(t).slice(0, 3).join(' '),
				// Turbo is dark at both ends and light in the middle: between these two
				// the dark ink reads better than the white.
				light: t !== null && t > 0.17 && t < 0.81,
				href: d?.first ? driveHref(d.first) : null,
				title: `${dayName(day)}: ${!d ? 'no data' : d.first ? km(d.m) : 'no drive'}`
			};
		});
		const lead = weekday(days[0]);
		const months =
			shown.kind === 'year'
				? days.flatMap((day, i) =>
						day.endsWith('-01')
							? [{ col: Math.floor((lead + i) / 7) + 1, day, label: monthWord(day) }]
							: []
					)
				: [];
		return { cells, lead, months, max };
	});
	const SCALE_PX = 240;
	// theme-lint: data colour (Turbo distance scale)
	const SCALE_COLOURS = `linear-gradient(to right, ${Array.from(
		{ length: 21 },
		(_, i) =>
			`rgb(${turboColor(calendarShade(i / 20))
				.slice(0, 3)
				.join(' ')})`
	).join(', ')})`;
	const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

	/** A year's strip opens on its newest weeks. */
	function toNewest(node: HTMLElement) {
		const at = node.querySelector<HTMLElement>('[data-today]');
		node.scrollLeft = at ? at.offsetLeft - node.clientWidth + 40 : node.scrollWidth;
	}

	// ── Hours ────────────────────────────────────────────────────────────────

	const hours = $derived.by(() => {
		if (!review) return null;
		const rows = (['weekday', 'weekend'] as const).map((k) => {
			const h = review!.hours[k];
			return {
				label: k === 'weekday' ? 'Weekdays' : 'Weekends',
				per: h.s.map((s) => (h.days ? s / h.days / 60 : 0))
			};
		});
		const max = Math.max(1 / 60, ...rows.flatMap((r) => r.per));
		return { rows, max };
	});

	/** Figures and ways of the period asked for, both: a picture is never a mixture. */
	const current = $derived(figuresAnswer?.key === wanted && trackAnswer?.key === wanted);

	const records = browser && !!recordableType();

	const subject = $derived.by((): PictureReview | null => {
		const ref = parseDeviceRefKey(selected ?? '');
		if (!ref || !current || !review || !trackAnswer) return null;
		const { base, frame } = trackAnswer.data;
		return { ...ref, review, ...base, frame, all, view: hand };
	});
	/** What the sheet of picture and video is told while it is open. */
	const sheet = writable<Parameters<Parameters<ReviewPages['state']['subscribe']>[0]>[0]>(null);
	const pages: ReviewPages = {
		state: sheet,
		pick: (p) => {
			if (!gone) period = p;
		}
	};
	let given: PictureReview | null = null;
	$effect(() => {
		given = subject ?? given;
		if (!given) return;
		const since = review?.since ?? null;
		sheet.set({ subject: given, period, title, since, current: !!subject, failed });
	});

	function openSheet(as: 'picture' | 'video') {
		if (subject) {
			const { serverId, deviceId } = subject;
			openShare({ serverId, deviceId, as, period: subject, pages });
		}
	}

	/** Closing the sheet goes back an entry, whose address has the period it was opened on. */
	function readdress() {
		periodUrl.write({ period: periodKey(period) });
		if (selected) tripUrl.write({ device: selected, from: null, to: null });
	}
</script>

<svelte:window onpopstate={readdress} />

<svelte:head>
	<title>KalaMaps - Insights · Review</title>
</svelte:head>

<InsightsFrame current={TOOL.href} bind:menuOpen bind:isMobile bind:insetLeft bind:insetBottom />

{#snippet scale(max: number, knee?: number)}
	<div class="scale" aria-hidden="true">
		<div style:width="{SCALE_PX}px">
			<i style:background={SCALE_COLOURS}></i>
			{#each scaleMarks(max, SCALE_PX, knee) as m (m.text)}
				<span style:left="{m.share * 100}%">{m.text}</span>
			{/each}
		</div>
	</div>
{/snippet}

<main
	class="review km-scroll"
	class:more={!noDevices && !failed && (!review || filled)}
	style:left="{insetLeft}px"
	style:bottom="{insetBottom}px"
>
	<section class="hero">
		<ReviewMap
			ways={lines ?? []}
			bounds={hand ? null : bounds}
			onhand={(view) => (hand = view)}
			{padding}
			of={trackAnswer?.device ?? null}
			dim={oldTrack}
			layers={data.layerConfig}
			{onview}
		/>
		<div class="head" bind:clientHeight={headH}>
			<div class="row">
				<div class="devices">
					<div class="device-box">
						<DevicePanel
							devices={listing.devices}
							serverNames={data.serverNames ?? {}}
							{prefs}
							disabledCount={listing.disabledCount}
							showRange={false}
							picked={selected}
							onpick={pickDevice}
							bind:open={devicesOpen}
						/>
					</div>
				</div>
				<PeriodControl
					part="kind"
					{period}
					{title}
					since={null}
					disabled={gone}
					onpick={(p) => (period = p)}
				/>
			</div>
			<PeriodControl
				part="step"
				{period}
				{title}
				since={review?.since ?? null}
				disabled={gone}
				onpick={(p) => (period = p)}
			/>
		</div>
		<div class="foot" bind:clientHeight={footH}>
			<div class="sums" class:stale={oldFigures} aria-busy={oldFigures}>
				{#if failed}
					<p class="quiet" role="alert">The review could not be loaded.</p>
				{:else if noDevices}
					<p class="quiet">No device to show.</p>
				{:else if !review || !f}
					<p class="quiet">Loading…</p>
				{:else if !f.drives}
					<p class="quiet">
						{review.days.length ? 'No drives' : 'Nothing recorded'} in {shownTitle}.
					</p>
				{:else}
					<div class="big">
						{fmtKm(f.distanceM / 1000)}<span>
							km{#if review.running && shown.kind !== 'all'}<small>so far</small>{/if}
						</span>
					</div>
					<p class="sum">
						{f.drives}
						{f.drives === 1 ? 'drive' : 'drives'} · {fmtDuration(f.drivingS)} on the move ·
						{f.daysDriven}
						{f.daysDriven === 1 ? 'day' : 'days'}
					</p>
				{/if}
			</div>
			<div class="acts">
				<!-- Holds its room, so that a gesture does not move the buttons. -->
				<button
					type="button"
					class="round"
					class:none={!further && !hand}
					aria-label={hand ? 'Reset view' : 'Everything'}
					title={hand ? 'Reset view' : 'Everything'}
					aria-pressed={hand ? undefined : all}
					disabled={!current}
					onclick={() => (hand ? (hand = null) : (all = !all))}
				>
					<span class="material-icons">
						{hand ? 'fit_screen' : all ? 'zoom_in_map' : 'zoom_out_map'}
					</span>
				</button>
				<button
					type="button"
					class="go"
					disabled={!current || !f?.drives}
					onclick={() => openSheet('picture')}
				>
					<span class="material-icons">photo_camera</span>Picture
				</button>
				{#if records}
					<button
						type="button"
						disabled={!current || !f?.drives}
						onclick={() => openSheet('video')}
					>
						<span class="material-icons">movie</span>Video
					</button>
				{/if}
			</div>
		</div>
	</section>

	{#if review && f && filled}
		<div class="wrap" class:stale={oldFigures} aria-busy={oldFigures}>
			<section class="tiles">
				{#each tiles as t (t.label)}
					<svelte:element this={t.href ? 'a' : 'div'} class="tile" href={t.href}>
						<span class="label">{t.label}</span>
						<b>{t.value}</b>
						{#if t.note}<span class="note">{t.note}</span>{/if}
						{#if t.diff}<span class="diff">{t.diff}</span>{/if}
					</svelte:element>
				{/each}
			</section>
			{#if before && review.running}
				<p class="quiet">Compared with the first {before.days} days of {beforeTitle}.</p>
			{/if}
			{#if review.since && review.since > review.from}
				<p class="quiet">
					Records begin {fullDate(review.since)}.
				</p>
			{/if}

			{#if record}
				<section class="card">
					<h2>Months</h2>
					<div class="record">
						<span></span>
						{#each 'JFMAMJJASOND' as letter, i (i)}<span class="dow">{letter}</span>{/each}
						{#each record.years as cells (cells[0].month)}
							{@const year = Number(cells[0].month.slice(0, 4))}
							<button type="button" class="yr" onclick={() => open('year', year)}>{year}</button>
							{#each cells as c, i (c.month)}
								<button
									type="button"
									class="day"
									class:rec={c.rec}
									class:on={c.rgb}
									class:future={c.future}
									style:--c={c.rgb}
									disabled={!c.rec}
									title={c.title}
									aria-label={c.title}
									onclick={() => open('month', year, i + 1)}
								></button>
							{/each}
						{/each}
					</div>
					{@render scale(record.max, MONTH_KNEE_M)}
				</section>
			{/if}

			{#if calendar}
				<section class="card">
					<h2>Days</h2>
					<!-- Anew per answer, so a year's strip opens on its own newest weeks. -->
					{#key figuresAnswer?.key}
						{#if shown.kind === 'month'}
							<div class="month">
								{#each WEEKDAYS as w (w)}<span class="dow">{w}</span>{/each}
								{#each { length: calendar.lead }, i (i)}<span></span>{/each}
								{#each calendar.cells as c (c.day)}
									<svelte:element
										this={c.href ? 'a' : 'span'}
										class="day"
										class:rec={c.rec}
										class:light={c.light}
										class:on={c.rgb}
										class:future={c.future}
										style:--c={c.rgb}
										href={c.href}
										title={c.title}
										aria-label={c.title}>{c.n}</svelte:element
									>
								{/each}
							</div>
						{:else}
							<div class="year km-scroll" use:toNewest>
								<div class="months">
									{#each calendar.months as m (m.col)}
										<button
											type="button"
											style:grid-column={m.col}
											onclick={() => open('month', shown.year, Number(m.day.slice(5, 7)))}
											>{m.label}</button
										>
									{/each}
								</div>
								<div class="weeks">
									{#each { length: calendar.lead }, i (i)}<span></span>{/each}
									{#each calendar.cells as c (c.day)}
										<svelte:element
											this={c.href ? 'a' : 'span'}
											class="day"
											class:rec={c.rec}
											class:on={c.rgb}
											class:future={c.future}
											style:--c={c.rgb}
											data-today={c.day === review.today ? true : undefined}
											href={c.href}
											title={c.title}
											aria-label={c.title}
										></svelte:element>
									{/each}
								</div>
							</div>
						{/if}
					{/key}
					{@render scale(calendar.max)}
				</section>
			{/if}

			{#if review.stays.length}
				{#key figuresAnswer?.key}
					<PlaceTimes
						stays={review.stays}
						period={{ from: review.from, to: review.to, tz: review.tz }}
						title={shownTitle}
						{driveHref}
					/>
				{/key}
			{/if}

			{#if hours && f.drives}
				<section class="card">
					<h2>Hours</h2>
					{#each hours.rows as r (r.label)}
						<div class="hours">
							<span class="label">{r.label}</span>
							<div class="bars">
								{#each r.per as v, h (h)}
									<i
										style:height="{(v / hours.max) * 100}%"
										class:zero={!v}
										title="{h}:00, {Math.round(v)} min a day"
									></i>
								{/each}
							</div>
						</div>
					{/each}
					<div class="axis">
						{#each [0, 6, 12, 18, 24] as h (h)}<span>{h}</span>{/each}
					</div>
					<p class="quiet">Time on the move per hour, on an average day of the kind.</p>
				</section>
			{/if}
		</div>
	{/if}
</main>

<style>
	.review {
		position: absolute;
		top: 0;
		right: 0;
		overflow-y: auto;
		/* The map keeps its width whether or not there are cards under it. */
		scrollbar-gutter: stable;
		background: var(--km-surface-deep);
		color: var(--km-text);
	}
	.hero {
		position: relative;
		height: 100%;
		min-height: 420px;
		overflow: hidden;
	}
	/* The first figures show above the fold, so the page is seen to go on. */
	.more .hero {
		height: calc(100% - 54px);
	}
	.head,
	.foot {
		position: absolute;
		left: 0;
		right: 0;
		z-index: 2;
		padding: 10px 14px;
		/* The map's own gestures reach through what is not a control. */
		pointer-events: none;
	}
	.head :global(:is(.seg, select, button)) {
		pointer-events: auto;
	}
	.head {
		top: 0;
		/* Over .foot, for the open device list. */
		z-index: 3;
		display: flex;
		flex-direction: column;
		gap: 8px;
		background: linear-gradient(var(--km-glass) 55%, transparent);
		padding-bottom: 22px;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		width: 100%;
		max-width: 560px;
		margin: 0 auto;
	}
	/* The device panel holds one line's room; its open list lies over the map. */
	.devices {
		position: relative;
		flex: 1;
		min-width: 0;
		height: 40px;
	}
	.devices .device-box {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		max-height: 65dvh;
		overflow-y: auto;
		z-index: 1;
		pointer-events: auto;
	}
	/* A long device name may need more than the line under it. */
	.row {
		width: fit-content;
		min-width: min(560px, 100%);
		max-width: 100%;
	}
	@media (max-width: 600px) {
		.row {
			flex-direction: column;
			align-items: stretch;
			gap: 8px;
		}
		.devices {
			flex: none;
		}
	}
	.foot {
		bottom: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		padding-top: 44px;
		/* Clear of the map's credit, two lines on a narrow phone. */
		padding-bottom: 28px;
		background: linear-gradient(transparent, var(--km-glass) 40%);
		text-align: center;
	}
	/* The room of the number and the line under it, so a message is as high. */
	.sums {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: flex-end;
		max-width: 100%;
		min-height: 80px;
	}
	.stale {
		opacity: 0.4;
	}
	/* One line at any length: a second one would lie over what is below. */
	.big {
		display: flex;
		align-items: center;
		white-space: nowrap;
		font-size: 54px;
		font-weight: 700;
		line-height: 1.05;
		color: var(--km-text-strong);
		font-variant-numeric: tabular-nums;
	}
	.big span {
		display: flex;
		flex-direction: column;
		margin-left: 6px;
		line-height: 1.1;
		text-align: left;
		font-size: 18px;
		font-weight: 600;
		color: var(--km-text-muted);
	}
	.big small {
		font-size: 13px;
	}
	.sum {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		margin: 2px 0 0;
		font-size: 14px;
		line-height: 21px;
		color: var(--km-text-2);
	}
	.quiet {
		margin: 0;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.acts {
		display: flex;
		gap: 8px;
		margin-top: 10px;
		pointer-events: auto;
	}
	.acts button {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 40px;
		padding: 0 18px;
		border: 1px solid var(--km-border-strong);
		border-radius: 20px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}
	.acts .round.none {
		visibility: hidden;
	}
	.acts .round {
		justify-content: center;
		min-width: 40px;
		padding: 0;
	}
	.acts button[aria-pressed='true'] {
		border-color: var(--km-accent);
		color: var(--km-accent);
	}
	.acts .go {
		background: var(--km-accent);
		border-color: var(--km-accent);
		color: var(--km-on-accent);
	}
	.acts button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.acts .material-icons {
		font-size: 18px;
	}
	.wrap {
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 900px;
		margin: 0 auto;
		padding: 12px 12px 28px;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
		gap: 8px;
	}
	.tile {
		display: flex;
		flex-direction: column;
		min-width: 0;
		padding: 10px 12px;
		border: 1px solid var(--km-divider-soft);
		border-radius: 10px;
		background: var(--km-surface);
		color: var(--km-text);
		text-decoration: none;
	}
	a.tile:hover {
		border-color: var(--km-accent);
	}
	.label,
	h2 {
		margin: 0;
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
		color: var(--km-text-muted);
	}
	a.tile .label::after {
		content: ' ›';
	}
	.tile b {
		font-size: 22px;
		color: var(--km-text-strong);
		font-variant-numeric: tabular-nums;
	}
	.note {
		font-size: 12px;
		color: var(--km-text-3);
	}
	.diff {
		margin-top: 2px;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px;
		border: 1px solid var(--km-divider-soft);
		border-radius: 10px;
		background: var(--km-surface);
	}
	/* Empty outline: no data. Filled quiet: on record, not driven. Turbo: distance. */
	.day {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		justify-content: center;
		border: 1px solid var(--km-divider);
		border-radius: 22%;
		color: var(--km-text-muted);
		font-size: 12px;
		text-decoration: none;
	}
	.day.rec {
		background: var(--km-surface-raised);
		border-color: var(--km-surface-raised);
	}
	/* theme-lint: data colour (Turbo distance scale) */
	.day.on {
		background: rgb(var(--c));
		border-color: rgb(var(--c));
		color: var(--km-day-ink-light);
		font-weight: 600;
	}
	.day.light {
		color: var(--km-day-ink-dark);
	}
	.day.future {
		border-color: transparent;
		opacity: 0.45;
	}
	a.day:hover {
		outline: 2px solid var(--km-text);
	}
	.month {
		display: grid;
		grid-template-columns: repeat(7, 1fr);
		gap: 5px;
		max-width: 420px;
		width: 100%;
		margin: 0 auto;
	}
	.month .day {
		aspect-ratio: 1;
	}
	.dow {
		text-align: center;
		font-size: 11px;
		color: var(--km-text-faint);
	}
	.record {
		display: grid;
		grid-template-columns: auto repeat(12, 1fr);
		gap: 3px;
		max-width: 480px;
		width: 100%;
		margin: 0 auto;
	}
	.record .day {
		height: 26px;
		min-width: 0;
		padding: 0;
		background: transparent;
		cursor: pointer;
	}
	.record .day.rec {
		background: var(--km-surface-raised);
	}
	/* theme-lint: data colour (Turbo distance scale) */
	.record .day.on {
		background: rgb(var(--c));
	}
	.record .day:disabled {
		cursor: default;
	}
	.yr,
	.months button {
		border: 0;
		background: none;
		padding: 0;
		color: var(--km-text-muted);
		font: inherit;
		cursor: pointer;
	}
	.yr {
		padding-right: 6px;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		text-align: left;
	}
	.months button {
		/* As wide as its word, past its own week's column. */
		width: max-content;
		text-align: left;
		min-height: 24px;
		color: var(--km-text-3);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.year {
		position: relative;
		overflow-x: auto;
		padding: 2px 2px 8px;
	}
	.months,
	.weeks {
		display: grid;
		grid-auto-columns: 13px;
		column-gap: 2px;
		width: max-content;
		margin: 0 auto;
	}
	.months {
		grid-template-columns: repeat(54, 13px);
		font-size: 10px;
		color: var(--km-text-faint);
		white-space: nowrap;
	}
	.weeks {
		grid-template-columns: repeat(54, 13px);
		grid-template-rows: repeat(7, 13px);
		grid-auto-flow: column;
		row-gap: 2px;
		margin-top: 3px;
	}
	/* The sides hold the half of an end's number that stands past the bar. */
	.scale {
		display: flex;
		justify-content: center;
		padding: 0 30px;
		font-size: 11px;
		line-height: 15px;
		color: var(--km-text-muted);
	}
	.scale div {
		position: relative;
		flex: none;
		height: 24px;
	}
	.scale i {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: 7px;
		border-radius: 4px;
	}
	.scale span {
		position: absolute;
		top: 9px;
		transform: translateX(-50%);
		white-space: nowrap;
	}
	.hours {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.bars {
		display: grid;
		grid-template-columns: repeat(24, 1fr);
		align-items: end;
		gap: 2px;
		height: 62px;
		border-bottom: 1px solid var(--km-border);
	}
	.bars i {
		min-height: 2px;
		border-radius: 2px 2px 0 0;
		background: var(--km-accent);
	}
	.bars i.zero {
		min-height: 0;
	}
	.axis {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: var(--km-text-faint);
	}
	/* A desktop keeps the figures in reach under the map. */
	@media (min-width: 1024px) {
		.hero,
		.more .hero {
			height: min(78%, 760px);
		}
	}
</style>
