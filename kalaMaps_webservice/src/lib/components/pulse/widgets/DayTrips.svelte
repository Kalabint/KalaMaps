<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'day-trips',
		title: 'Trips of the day',
		description: 'The selected day’s trips, each linking to its replay.',
		needs: ['detail'],
		defaultOn: true,
		order: 40
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { clockAt, longDay } from '$lib/utils/dateLabels';
	import { replayHref } from '../helpers';
	import { driveTopKmh } from '$lib/utils/driveSummary';
	import type { PulseWidgetCtx } from '../types';
	import { places } from '$lib/stores/places';
	import { routeLabel } from '$lib/utils/places';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	/** '' before the first answer names a day. */
	const dayText = $derived(ctx.isToday ? 'today' : longDay(ctx.day));
	const dayTrips = $derived((ctx.detail?.trips ?? []).filter((t) => t.day === ctx.day));
	const hm = $derived(
		new Intl.DateTimeFormat('en-GB', {
			timeZone: ctx.tz,
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23'
		})
	);
	/** Share of the device-local day (0..1) at an instant. */
	function dayShare(ms: number): number {
		const p = hm.formatToParts(ms);
		const n = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
		return (n('hour') * 60 + n('minute')) / 1440;
	}
	const strip = $derived(
		dayTrips.map((t) => {
			const left = dayShare(t.startedAt);
			return { t, left, width: Math.min((t.endedAt - t.startedAt) / 86_400_000, 1 - left) };
		})
	);
	const TICKS = [0, 6, 12, 18, 24];
	const routes = $derived(new Map(dayTrips.map((t) => [t.startedAt, routeLabel($places, t)])));
	/** With a named end on the day, the places stand where the length bars do. */
	const named = $derived([...routes.values()].some(Boolean));
	const dayTripMax = $derived(Math.max(1, ...dayTrips.map((t) => t.distanceM)));
	const dayReplay = $derived(
		dayTrips.length
			? replayHref(ctx.device.key, dayTrips[0].startedAt, dayTrips[dayTrips.length - 1].endedAt)
			: null
	);
</script>

<section class="card">
	<div class="card-head">
		<h3>{dayText ? `${dayText} · ` : ''}trips</h3>
		{#if dayReplay}
			<a class="act" href={dayReplay}
				><span class="material-icons">play_circle</span>Replay the day</a
			>
		{/if}
	</div>
	{#if dayTrips.length === 0}
		<p class="hint">{ctx.detail ? 'No trips on this day.' : ''}</p>
	{:else}
		<div class="strip" role="img" aria-label="Trips on the 24 hour day">
			{#each strip as s (s.t.startedAt)}
				<i
					class:hot={ctx.hoverTrip?.startedAt === s.t.startedAt}
					style:left="{s.left * 100}%"
					style:width="{s.width * 100}%"
				></i>
			{/each}
		</div>
		<div class="ticks">
			{#each TICKS as h (h)}
				<span style:left="{(h / 24) * 100}%" class:first={h === 0} class:last={h === 24}>{h} h</span
				>
			{/each}
		</div>
		<div class="list">
			{#each dayTrips as t (t.startedAt)}
				{@const top = driveTopKmh(t)}
				<a
					class="row trip"
					href={replayHref(ctx.device.key, t.startedAt, t.endedAt)}
					title="Open in replay"
					onpointerenter={() => ctx.setHoverTrip(t)}
					onpointerleave={() => ctx.setHoverTrip(null)}
				>
					<span class="when">{clockAt(t.startedAt)}–{clockAt(t.endedAt)}</span>
					{#if named}
						<span class="route" title={routes.get(t.startedAt)}
							>{routes.get(t.startedAt) ?? ''}</span
						>
					{:else}
						<span class="meter"
							><i style:width="{Math.max(4, (t.distanceM / dayTripMax) * 100)}%"></i></span
						>
					{/if}
					<span class="dur">{fmtDuration(t.durationS)}</span>
					<span class="km">{fmtDistance(t.distanceM)}</span>
					<span class="kmh">{top === null ? '' : `${top} km/h`}</span>
					<span class="material-icons go">play_arrow</span>
				</a>
			{/each}
		</div>
	{/if}
</section>

<style>
	.strip {
		position: relative;
		height: 14px;
		background: var(--km-surface);
		border-bottom: 1px solid var(--km-border);
	}
	.strip i {
		position: absolute;
		top: 0;
		bottom: 0;
		min-width: 2px;
		background: var(--km-accent);
	}
	.strip i.hot {
		background: var(--km-accent-hover);
	}
	.ticks {
		position: relative;
		height: 14px;
		margin-bottom: 8px;
		color: var(--km-text-faint-2);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}
	.ticks span {
		position: absolute;
		top: 2px;
		transform: translateX(-50%);
		white-space: nowrap;
	}
	.ticks span.first {
		transform: none;
	}
	.ticks span.last {
		transform: translateX(-100%);
	}
	.trip .when {
		min-width: 92px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.trip .route {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.trip .meter {
		flex: 1;
		min-width: 30px;
		height: 6px;
		background: var(--km-bg);
		border-radius: 3px;
		overflow: hidden;
	}
	.trip .meter i {
		display: block;
		height: 100%;
		background: var(--km-accent);
	}
	.trip .dur,
	.trip .kmh {
		color: var(--km-text-muted);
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
		color: var(--km-text-faint-3);
		font-size: 18px;
	}
	.row:hover .go {
		color: var(--km-accent);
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
		color: var(--km-accent);
		font-size: 12px;
		text-decoration: none;
	}
	.act .material-icons {
		font-size: 17px;
	}
</style>
