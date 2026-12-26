<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'routine-blocks',
		title: 'By time of day',
		description:
			'The routine score of each hour of each day, against the usual for that hour of day.',
		needs: ['routine'],
		defaultOn: true,
		order: 100
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import { pct } from '../helpers';
	import { turboHex } from '$lib/utils/colormap';
	import { dayLabel } from '$lib/utils/dateLabels';
	import type { PulseWidgetCtx } from '../types';

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	/** The km colour scale (Turbo), run backwards: usual (1) is the dark end, unusual (0) the hot one. */
	const fill = (v: number) => turboHex(1 - v);
	const SWATCH = `linear-gradient(to right, ${Array.from({ length: 9 }, (_, i) => turboHex(1 - i / 8)).join(', ')})`;

	const hh = (h: number) => String(h).padStart(2, '0');
	const shortDate = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}.`;
	const pctText = (v: number) => pct(v).replace('%', ' %');
	/** Logged, but with no usual to score against: neutral, so it is not read off the scale. */
	const UNSCORED = 'var(--km-border-loud)';

	const days = $derived(ctx.routine?.hourly.days ?? []);
	const dense = $derived(days.length > 7);
	const rowH = $derived(days.length > 14 ? 7 : 14);
	const selIdx = $derived(days.indexOf(ctx.day));
	const unscored = $derived(
		new Set((ctx.routine?.hourly.unscored ?? []).map(([i, h]) => i * 24 + h))
	);

	/** Day label for row i: weekday up to 7 d, else a date on every 7th row from the newest. */
	function dayText(i: number): string {
		const d = days[i];
		if (!dense) return dayLabel(d);
		if (i === selIdx) return shortDate(d);
		const tick = (days.length - 1 - i) % 7 === 0;
		// A label is ~1.5 rows tall at 7 px rows: keep ticks clear of the selected one.
		return tick && (selIdx < 0 || Math.abs(i - selIdx) > 2) ? shortDate(d) : '';
	}
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card" aria-label="Routine by day and hour">
		<div class="card-head"><h3>by time of day</h3></div>
		<div class="heat">
			<div class="days" style:height="{days.length * rowH}px">
				{#each days as d, i (d)}
					<span class="dl" class:sel={d === ctx.day} style:top="{i * rowH + rowH / 2}px"
						>{dayText(i)}</span
					>
				{/each}
			</div>
			<div class="grid" style:grid-template-rows="repeat({days.length}, {rowH}px)">
				{#each rt.hourly.scores as row, i (days[i])}
					{#each row as v, h (h)}
						{@const bare = unscored.has(i * 24 + h)}
						<span
							class="cell"
							style:background={v !== null ? fill(v) : bare ? UNSCORED : null}
							title="{dayLabel(days[i])} {hh(h)}:00 · {v !== null
								? pctText(v)
								: bare
									? 'logged, no usual yet'
									: 'not logged'}"
						></span>
					{/each}
				{/each}
			</div>
			<div class="axis">
				{#each [0, 6, 12, 18, 24] as h (h)}
					<span class="tick t{h}" style:left="{(h / 24) * 100}%">{h}</span>
				{/each}
			</div>
		</div>
		<div class="key">
			<span class="muted">usual</span>
			<span class="swatch" style:background={SWATCH}></span>
			<span class="muted">unusual</span>
			{#if unscored.size}
				<span class="swatch one gap" style:background={UNSCORED}></span>
				<span class="muted">logged, no usual yet</span>
			{/if}
			<span class="muted gap">empty = not logged</span>
		</div>
	</section>
{/if}

<style>
	.heat {
		display: grid;
		grid-template-columns: 34px minmax(0, 1fr);
		font-size: 10.5px;
		font-variant-numeric: tabular-nums;
		color: var(--km-text-muted);
	}
	.days {
		position: relative;
	}
	.dl {
		position: absolute;
		right: 5px;
		transform: translateY(-50%);
		font-size: 10px;
		line-height: 10px;
		white-space: nowrap;
	}
	.dl.sel {
		color: var(--km-text);
		font-weight: 700;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(24, minmax(0, 1fr));
		gap: 0;
	}
	.cell {
		display: block;
		border-radius: 0;
	}
	.axis {
		grid-column: 2;
		position: relative;
		height: 14px;
		margin-top: 3px;
		font-size: 10px;
		line-height: 12px;
	}
	.tick {
		position: absolute;
		transform: translateX(-50%);
	}
	.tick.t0 {
		transform: none;
	}
	.tick.t24 {
		transform: translateX(-100%);
	}
	.key {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-top: 8px;
		font-size: 10.5px;
	}
	.swatch {
		width: 48px;
		height: 8px;
	}
	.swatch.one {
		width: 8px;
	}
	.gap {
		margin-left: auto;
	}
</style>
