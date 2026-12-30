<!--
  Time at places, the review's card: a row per place with its share of the
  standing time, opening to the usual times and the single stays.
-->
<script lang="ts">
	import { placeSheet, places } from '$lib/stores/places';
	import { PLACE_ICONS } from '$lib/utils/places';
	import {
		fmtStay,
		groupStays,
		usualTimes,
		type PlaceStays,
		type Stay,
		type StayPeriod
	} from '$lib/shared/stays';
	import type { ReviewDrive } from '$lib/shared/review';

	let {
		stays,
		period,
		title,
		driveHref
	}: {
		stays: Stay[];
		period: StayPeriod;
		/** "December 2026" or "2026". */
		title: string;
		driveHref: (d: ReviewDrive) => string;
	} = $props();

	const FIRST_STAYS = 10;
	const FIRST_ROWS = 8;

	let open = $state<string | null>(null);
	let allStays = $state(false);
	let allRows = $state(false);

	const rows = $derived(groupStays(stays, $places, period));
	const whole = $derived(rows.reduce((n, r) => n + (r.totalS ?? 0), 0));
	// The last row, the other stops, stays in sight when the list is cut.
	const shown = $derived(
		allRows || rows.length <= FIRST_ROWS + 1
			? rows
			: [...rows.slice(0, FIRST_ROWS), ...rows.filter((r) => r.kind === 'other')]
	);

	function toggle(key: string) {
		open = open === key ? null : key;
		allStays = false;
	}

	const label = (r: PlaceStays) =>
		r.place?.name ?? (r.kind === 'other' ? 'Other stops' : 'Unnamed place');
	const icon = (r: PlaceStays) =>
		r.place ? PLACE_ICONS[r.place.icon] : r.kind === 'other' ? 'more_horiz' : 'location_searching';
	const nameIt = (r: PlaceStays) => placeSheet.set({ lat: r.at[1], lon: r.at[0] });

	const day = (ms: number) =>
		new Date(ms).toLocaleDateString(undefined, {
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			timeZone: period.tz
		});
	const shortDay = (ms: number) =>
		new Date(ms).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			timeZone: period.tz
		});
	const time = (ms: number, timeZone = period.tz) =>
		new Date(ms).toLocaleTimeString(undefined, {
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
			timeZone
		});
	const clock = (minutes: number | null) =>
		minutes === null ? '–' : time(minutes * 60_000, 'UTC');
	const calendarDay = (ms: number) =>
		new Date(ms).toLocaleDateString('en-CA', { timeZone: period.tz });
	/** Of a running stay whose device was not heard from today: up to when it was. */
	function silentSince(s: Stay): string | null {
		const last = s.until ?? s.arrived!;
		const today = calendarDay(Date.now());
		if (calendarDay(last) >= today) return null;
		return new Date(last).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			...(calendarDay(last).slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }),
			timeZone: period.tz
		});
	}
	/** The time of leaving, with its date where that is not the day of arriving. */
	const leftAt = (s: Stay) =>
		day(s.left!) === day(s.arrived ?? s.left!)
			? time(s.left!)
			: `${shortDay(s.left!)} ${time(s.left!)}`;

	function usual(r: PlaceStays) {
		const u = usualTimes(r.stays, period);
		return (
			[
				['Weekdays', u.weekday],
				['Weekends', u.weekend]
			] as const
		).filter(([, t]) => t.arrive !== null || t.leave !== null);
	}
</script>

<section class="card">
	<h2>Places</h2>
	<ul>
		{#each shown as r (r.key)}
			{@const isOpen = open === r.key}
			<li class:isOpen>
				<button type="button" class="open" aria-expanded={isOpen} onclick={() => toggle(r.key)}>
					<span class="material-icons" aria-hidden="true">{icon(r)}</span>
					<span class="who">
						<span class="name">{label(r)}</span>
						<span class="sub">
							{#if r.count}{r.count} {r.count === 1 ? 'stay' : 'stays'}{:else}time not recorded{/if}
						</span>
					</span>
					<b>{r.totalS === null ? '' : fmtStay(r.totalS)}</b>
					<span class="material-icons chev" aria-hidden="true">
						{isOpen ? 'expand_less' : 'expand_more'}
					</span>
				</button>
				<div class="bar" aria-hidden="true">
					<i style:width="{whole ? ((r.totalS ?? 0) / whole) * 100 : 0}%"></i>
				</div>
				{#if r.kind === 'spot'}
					<button type="button" class="name-it" onclick={() => nameIt(r)}>
						<span class="material-icons" aria-hidden="true">add_location_alt</span>Name this place
					</button>
				{/if}

				{#if isOpen}
					<div class="more">
						{#if r.kind !== 'other'}
							{@const times = usual(r)}
							{#if times.length}
								<table>
									<thead>
										<tr><th>Usually</th><th>arrives</th><th>leaves</th></tr>
									</thead>
									<tbody>
										{#each times as [kind, t] (kind)}
											<tr>
												<th scope="row">{kind}</th>
												<td>{clock(t.arrive)}</td>
												<td>{clock(t.leave)}</td>
											</tr>
										{/each}
									</tbody>
								</table>
							{/if}
						{/if}
						{#if r.avgS !== null}
							<p class="avg">
								Average stay {fmtStay(r.avgS)} · on {r.days}
								{r.days === 1 ? 'day' : 'days'}
							</p>
						{/if}
						<ol>
							{#each allStays ? r.stays : r.stays.slice(0, FIRST_STAYS) as s, i (i)}
								<li>
									<span class="day">{day(s.arrived ?? s.left!)}</span>
									<span class="when">
										{#if s.arrived === null}
											<span class="missing">arrived: not recorded</span> · {leftAt(s)}
										{:else}
											{#if s.running}since{/if}
											{#if s.drive !== null}
												<a
													href={driveHref({ startedAt: s.drive, endedAt: s.arrived, distanceM: 0 })}
													>{time(s.arrived)}</a
												>
											{:else}
												{time(s.arrived)}
											{/if}
											{#if s.left !== null}
												→ {leftAt(s)}
											{:else if !s.running}
												· <span class="missing">left: not recorded</span>
											{:else if silentSince(s)}
												· <span class="missing">last position {silentSince(s)}</span>
											{/if}
										{/if}
									</span>
									<span class="length">{s.lengthS === null ? '' : fmtStay(s.lengthS)}</span>
									<!-- A stay over an edge of the period counts in part. -->
									{#if s.insideS !== null && s.lengthS !== null && s.lengthS - s.insideS >= 60}
										<small>{fmtStay(s.insideS)} of it in {title}</small>
									{/if}
								</li>
							{/each}
						</ol>
						{#if !allStays && r.stays.length > FIRST_STAYS}
							<button type="button" class="pill all" onclick={() => (allStays = true)}>
								Show all {r.stays.length}
							</button>
						{/if}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
	{#if !allRows && shown.length < rows.length}
		<button type="button" class="pill all" onclick={() => (allRows = true)}>
			Show all {rows.length} places
		</button>
	{/if}
</section>

<style>
	.card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px;
		border: 1px solid var(--km-divider-soft);
		border-radius: 10px;
		background: var(--km-surface);
		font-variant-numeric: tabular-nums;
	}
	h2 {
		margin: 0;
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
		color: var(--km-text-muted);
	}
	ul,
	ol {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	ul > li {
		padding: 2px 0 8px;
	}
	ul > li + li {
		border-top: 1px solid var(--km-divider-soft);
		padding-top: 6px;
	}
	.open {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding: 0;
		border: none;
		background: none;
		color: var(--km-text);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.open > .material-icons {
		font-size: 20px;
		color: var(--km-text-3);
	}
	.open > .chev {
		color: var(--km-text-faint);
	}
	.who {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}
	.name {
		overflow: hidden;
		font-size: 14px;
		font-weight: 600;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: var(--km-text-strong);
	}
	.sub {
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.open b {
		font-size: 18px;
		white-space: nowrap;
		color: var(--km-text-strong);
	}
	.pill {
		display: flex;
		flex: none;
		align-items: center;
		gap: 4px;
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid var(--km-border-strong);
		border-radius: 18px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.name-it {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		margin: 2px 0 -6px;
		padding: 0 0 0 30px;
		border: none;
		background: none;
		color: var(--km-accent);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.name-it .material-icons {
		font-size: 16px;
	}
	.all {
		align-self: center;
		margin: 6px auto 0;
	}
	.bar {
		height: 6px;
		margin-top: 2px;
		border-radius: 3px;
		background: var(--km-surface-raised);
	}
	.bar i {
		display: block;
		height: 100%;
		border-radius: 3px;
		background: var(--km-accent);
	}
	.more {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 10px;
	}
	table {
		border-collapse: collapse;
		font-size: 13px;
	}
	th,
	td {
		padding: 2px 0;
		text-align: right;
	}
	th:first-child {
		text-align: left;
	}
	thead th {
		font-size: 11px;
		font-weight: 400;
		color: var(--km-text-muted);
	}
	tbody th {
		font-weight: 400;
		color: var(--km-text-2);
	}
	td {
		width: 72px;
		font-size: 16px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	th:not(:first-child) {
		width: 72px;
	}
	.avg {
		margin: 0;
		font-size: 12px;
		color: var(--km-text-3);
	}
	ol li {
		display: grid;
		grid-template-columns: 82px minmax(0, 1fr) auto;
		gap: 8px;
		align-items: baseline;
		padding: 6px 0;
		border-top: 1px solid var(--km-divider-soft);
		font-size: 13px;
	}
	.day {
		color: var(--km-text-2);
		white-space: nowrap;
	}
	.when a {
		padding: 6px 2px;
		color: var(--km-accent);
	}
	.missing {
		color: var(--km-text-muted);
	}
	.length {
		text-align: right;
		white-space: nowrap;
		color: var(--km-text-strong);
	}
	small {
		grid-column: 2 / -1;
		text-align: right;
		font-size: 11px;
		color: var(--km-text-muted);
	}
</style>
