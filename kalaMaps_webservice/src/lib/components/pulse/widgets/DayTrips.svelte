<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'day-trips',
		title: 'Trips of the day',
		description: 'The selected day’s trips, each linking to its replay.',
		area: 'main',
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
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const dayTrips = $derived((ctx.detail?.trips ?? []).filter((t) => t.day === ctx.day));
	const dayTripMax = $derived(Math.max(1, ...dayTrips.map((t) => t.distanceM)));
	const dayReplay = $derived(
		dayTrips.length
			? replayHref(ctx.device.key, dayTrips[0].startedAt, dayTrips[dayTrips.length - 1].endedAt)
			: null
	);
</script>

<section class="card">
	<div class="card-head">
		<h3>{ctx.isToday ? 'today' : longDay(ctx.day)} · trips</h3>
		{#if dayReplay}
			<a class="act" href={dayReplay}
				><span class="material-icons">play_circle</span>Replay the day</a
			>
		{/if}
	</div>
	{#if dayTrips.length === 0}
		<p class="hint">{ctx.detail ? 'No trips on this day.' : ''}</p>
	{:else}
		<div class="list">
			{#each dayTrips as t (t.startedAt)}
				<a
					class="row trip"
					href={replayHref(ctx.device.key, t.startedAt, t.endedAt)}
					title="Open in replay"
					onpointerenter={() => ctx.setHoverTrip(t)}
					onpointerleave={() => ctx.setHoverTrip(null)}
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

<style>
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
</style>
