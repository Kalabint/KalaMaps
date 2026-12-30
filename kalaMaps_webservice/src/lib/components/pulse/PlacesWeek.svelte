<!-- The Places card's week: one line per local day, 0 to 24 h, newest at the bottom. -->
<script lang="ts">
	import {
		isMonday,
		type LineStyle,
		type LocalDay,
		type Piece,
		type StaySpan
	} from '$lib/utils/pulsePlaces';
	import type { FoundPlace } from '$lib/shared/foundPlaces';

	let {
		days,
		stays,
		drives,
		style,
		nameOf,
		day,
		place,
		onDay,
		onPlace
	}: {
		days: readonly LocalDay[];
		/** Per day, like `days`. */
		stays: readonly Piece<StaySpan>[][];
		drives: readonly Piece<{ from: number; to: number }>[][];
		style: LineStyle;
		nameOf: (p: FoundPlace) => { text?: string; guess: boolean };
		/** The pressed day's index and the pressed place's key. */
		day: number | null;
		place: string | null;
		onDay: (i: number) => void;
		onPlace: (p: FoundPlace) => void;
	} = $props();

	const HOURS = [0, 6, 12, 18, 24];
	const pct = (h: number) => (h / 24) * 100;

	// The labels are calendar dates, read as UTC so that no zone shifts them.
	const fmt = (o: Intl.DateTimeFormatOptions) => {
		const f = new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' });
		return (d: string) => f.format(new Date(`${d}T00:00:00Z`)).replace(',', '');
	};
	const weekdayDay = fmt({ weekday: 'short', day: 'numeric' });
	const dayMonth = fmt({ day: 'numeric', month: 'short' });
	const spoken = fmt({ weekday: 'short', day: 'numeric', month: 'short' });

	const hhmm = (h: number) => {
		const m = Math.round(h * 60);
		return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
	};
	const span = (s: Piece<StaySpan>) => {
		const name = s.item.p.dismissed ? 'A dismissed spot' : nameOf(s.item.p).text;
		return `${name ?? 'No name yet'}, ${hhmm(s.x0)} to ${hhmm(s.x1)}`;
	};
	const dayName = (i: number) =>
		`${spoken(days[i].day)}: ${stays[i].map(span).join('; ') || 'no stay recorded'}`;

	/** The name where it fits: whole, else its first part, else none. */
	function fit(node: HTMLElement, name: string) {
		let text = name;
		const run = () => {
			for (const t of [text, text.split(' · ')[0]]) {
				node.textContent = t;
				if (node.scrollWidth <= node.clientWidth) return;
			}
			node.textContent = '';
		};
		const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(run);
		ro?.observe(node);
		run();
		return {
			update(next: string) {
				text = next;
				run();
			},
			destroy: () => ro?.disconnect()
		};
	}
</script>

<div class="week {style}">
	<div class="day hours" aria-hidden="true">
		<span></span>
		<div class="axis">
			{#each HOURS as h (h)}<span style:left="{pct(h)}%">{h}</span>{/each}
		</div>
	</div>
	{#each days as d, i (d.day)}
		<div
			class="day"
			class:on={day === i}
			class:off={day !== null && day !== i}
			class:parted={style === 'calendar' && i > 0 && isMonday(d.day)}
		>
			<button
				type="button"
				class="label"
				aria-pressed={day === i}
				aria-label={dayName(i)}
				onclick={() => onDay(i)}
			>
				{#if style !== 'calendar'}{weekdayDay(d.day)}{:else if isMonday(d.day)}{dayMonth(
						d.day
					)}{/if}
			</button>
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
			<div class="bar" onclick={() => onDay(i)}>
				{#each [6, 12, 18] as h (h)}<i class="grid" style:left="{pct(h)}%"></i>{/each}
				{#each drives[i] as s (s.from)}
					<i class="drive" style:left="{pct(s.x0)}%" style:width="{pct(s.x1 - s.x0)}%"></i>
				{/each}
				{#each stays[i] as s (`${s.item.p.key}|${s.from}`)}
					{@const p = s.item.p}
					{@const n = p.dismissed ? { text: undefined, guess: false } : nameOf(p)}
					<button
						type="button"
						class="stay {s.item.kind}"
						class:faded={place !== null && place !== p.key}
						class:guess={n.guess}
						style:left="{pct(s.x0)}%"
						style:width="{pct(s.x1 - s.x0)}%"
						aria-label="{spoken(d.day)}, {span(s)}"
						aria-pressed={place === p.key}
						disabled={p.dismissed}
						onclick={(e) => {
							e.stopPropagation();
							onPlace(p);
						}}
					>
						{#if style !== 'calendar'}<span use:fit={n.text ?? ''}></span>{/if}
					</button>
				{/each}
			</div>
		</div>
	{/each}
</div>

<style>
	.week {
		--row: 36px;
		--left: 46px;
		margin-top: 12px;
	}
	.week.low {
		--row: 20px;
	}
	.week.calendar {
		--row: 8px;
	}
	.day {
		display: grid;
		grid-template-columns: var(--left) 1fr;
		align-items: center;
		margin-top: 6px;
	}
	.low .day {
		margin-top: 3px;
	}
	.calendar .day {
		margin-top: 1px;
	}
	.calendar .day.parted {
		margin-top: 6px;
	}
	.day.off {
		opacity: 0.25;
	}
	.day.hours {
		margin-top: 0;
		color: var(--km-text-muted);
		font-size: 12px;
	}
	.axis {
		position: relative;
		height: 16px;
	}
	.axis span {
		position: absolute;
		transform: translateX(-50%);
	}
	.axis span:first-child {
		transform: none;
	}
	.axis span:last-child {
		transform: translateX(-100%);
	}
	button {
		padding: 0;
		border: 0;
		font: inherit;
		cursor: pointer;
	}
	.label {
		height: var(--row);
		background: none;
		color: var(--km-text-muted);
		font-size: 11px;
		line-height: var(--row);
		text-align: left;
		white-space: nowrap;
	}
	.day.on .label {
		color: var(--km-text-strong);
		font-weight: 700;
	}
	.bar {
		position: relative;
		height: var(--row);
		background: var(--km-surface);
		cursor: pointer;
	}
	.day.on .bar {
		outline: 1px solid var(--km-text-muted);
		outline-offset: 1px;
	}
	.grid,
	.drive {
		position: absolute;
		pointer-events: none;
	}
	.grid {
		top: 0;
		bottom: 0;
		width: 1px;
		background: var(--km-divider-soft);
	}
	.drive {
		top: calc(50% - 1px);
		height: 2px;
		min-width: 2px;
		background: var(--km-text-3);
	}
	.stay {
		position: absolute;
		top: 0;
		bottom: 0;
		min-width: 2px;
		overflow: hidden;
		border-radius: 3px;
		color: var(--km-on-accent);
		font-size: 11px;
		text-align: left;
	}
	.calendar .stay {
		border-radius: 0;
	}
	.stay span {
		display: block;
		overflow: hidden;
		padding: 0 6px;
		white-space: nowrap;
	}
	.stay.guess {
		font-style: italic;
	}
	.stay.home {
		background: var(--km-place-home);
	}
	.stay.work {
		background: var(--km-place-work);
	}
	.stay.other {
		background: var(--km-place-other);
	}
	.stay.faded {
		opacity: 0.2;
	}
	.stay:disabled {
		cursor: default;
	}
</style>
