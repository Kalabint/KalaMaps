<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'trips-vs-usual',
		title: 'Trips vs usual',
		description:
			'Each trip of the chosen range by start time and length, against the 56 days before.',
		needs: ['routine'],
		defaultOn: true,
		order: 110
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { rangeLabel } from '../helpers';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const W = 330;
	const H = 210;
	const L = 30;
	const R = 8;
	const T = 8;
	const BOT = 20;
	const KM_MIN = 0.1;
	const KM_TICKS = [0.1, 1, 10, 100];
	const HOUR_TICKS = [0, 6, 12, 18, 24];
	const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

	/** binsB is per usual week (56 d / 8); scale it to the chosen range. */
	const scale = $derived(ctx.range / 7);
	const kmMax = $derived(
		Math.max(
			300,
			...(ctx.routine?.trips.pointsW.map((p) => p[1]) ?? []),
			...(ctx.routine?.trips.pointsB?.map((p) => p[1]) ?? [])
		)
	);
	const x = (h: number) => L + (h / 24) * (W - L - R);
	const y = (km: number) =>
		T + (1 - Math.log(km / KM_MIN) / Math.log(kmMax / KM_MIN)) * (H - T - BOT);
	const kmLabel = (k: number) => (k >= 1 ? String(k) : k.toFixed(1));
	const clock = (h: number) => {
		const m = Math.round(h * 60) % 1440;
		return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
	};
	const tip = (h: number, km: number, day: string) =>
		`${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]} ${clock(h)} · ${km.toFixed(1)} km`;
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>trips vs usual</h3>
			<span class="muted">{rangeLabel(ctx.range)}</span>
		</div>
		<div class="explore-row">
			<b>{rt.trips.countW}</b>
			{#if rt.trips.usualPerWeek !== null}
				<span class="cmp"
					>{(rt.trips.usualPerWeek * scale).toFixed(1)} usual{ctx.range === 7
						? ' per week'
						: ` in ${rangeLabel(ctx.range)}`}</span
				>
			{:else}
				<span class="cmp">no usual yet</span>
			{/if}
		</div>
		<svg
			class="scatter"
			viewBox="0 0 {W} {H}"
			role="img"
			aria-label="Each trip by start time and distance, against the trips before the range"
		>
			{#each KM_TICKS as k (k)}
				<line
					x1={L}
					x2={W - R}
					y1={y(k)}
					y2={y(k)}
					stroke="var(--km-divider-soft)"
					stroke-width="1"
				/>
				<text
					x={L - 4}
					y={y(k)}
					class="s-lbl"
					fill="var(--km-text-faint-2)"
					text-anchor="end"
					dy="3.5">{kmLabel(k)}</text
				>
			{/each}
			{#each HOUR_TICKS as h (h)}
				<line
					x1={x(h)}
					x2={x(h)}
					y1={T}
					y2={H - BOT}
					stroke="var(--km-divider-soft)"
					stroke-width="1"
				/>
				<text
					x={x(h)}
					y={H - BOT + 12}
					class="s-lbl"
					fill="var(--km-text-faint-2)"
					text-anchor={h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}>{h}</text
				>
			{/each}
			<text x={L - 4} y={T - 1} class="s-lbl" fill="var(--km-text-faint-2)" text-anchor="end"
				>km</text
			>
			{#each rt.trips.pointsB ?? [] as p, i (i)}
				<circle cx={x(p[0])} cy={y(p[1])} r="2.5" fill="var(--km-text-muted)" opacity="0.55" />
			{/each}
			{#each rt.trips.pointsW as p, i (i)}
				<circle
					cx={x(p[0])}
					cy={y(p[1])}
					r="3.5"
					fill={p[2] === ctx.day ? 'var(--km-primary-hi)' : 'var(--km-primary)'}
					stroke="var(--km-surface-sunk)"
					stroke-width="1"
				>
					<title>{tip(p[0], p[1], p[2])}</title>
				</circle>
			{/each}
			{#each rt.trips.pointsW as p, i (i)}
				<circle
					cx={x(p[0])}
					cy={y(p[1])}
					r="9"
					fill="transparent"
					role="button"
					tabindex="-1"
					aria-label={tip(p[0], p[1], p[2])}
					onclick={() => ctx.selectDay(p[2])}
					onkeydown={(e) => e.key === 'Enter' && ctx.selectDay(p[2])}
				/>
			{/each}
		</svg>
		<div class="chart-key">
			{#if rt.trips.pointsB}<span
					><i style="background:var(--km-text-muted);opacity:0.5;border-radius:50%"></i>56 days
					before</span
				>{/if}
			<span
				><i style="background:var(--km-primary);border-radius:50%"></i>{rangeLabel(ctx.range)}</span
			>
		</div>
	</section>
{/if}

<style>
	.scatter {
		display: block;
		width: 100%;
		height: auto;
		margin-top: 4px;
	}
	.s-lbl {
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}
	circle[role='button'] {
		cursor: pointer;
	}
</style>
