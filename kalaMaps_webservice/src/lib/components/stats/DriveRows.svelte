<!--
  A list of drives as day groups and rows, newest first as given: the markup
  DriveList and the merged list of several devices share. What a row does is
  the page's (onselect); a row marked open shows `detail` under it; `tag`
  puts a line of the page's own at the row's end (the merged list names the
  device there). With `marks`, a day header marks its whole day. With
  `isPicked`/`onpick`, a row also carries a tick box the pointer toggles into
  the page's selection, beside what the row itself does (the keyboard reaches
  the selection through onselect's event, Ctrl+Enter). The host sets
  --drive-bleed to its own side padding: rows then reach the host's edges while
  their text stays on the host's inset.
-->
<script lang="ts" generics="T extends Drive & { device?: string }">
	import type { Snippet } from 'svelte';
	import { dayGroups, avgKmh, type Drive } from '$lib/components/stats/DriveList.svelte';
	import { clockAt, longDay } from '$lib/utils/dateLabels';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { slideMark } from '$lib/utils/slideMark';
	import type { DriveMarks } from '$lib/utils/driveMarks';

	let {
		drives,
		isOpen,
		onselect,
		detail,
		tag,
		marks,
		isPicked,
		onpick
	}: {
		drives: readonly T[];
		/** Whether a row is the one shown open. */
		isOpen: (d: T) => boolean;
		/** A row was clicked; the event rides along for the host's Ctrl/Shift handling. */
		onselect: (d: T, e: MouseEvent) => void;
		detail?: Snippet<[T]>;
		tag?: Snippet<[T]>;
		marks?: DriveMarks<T>;
		/** Whether a row is in the page's selection; with `onpick`, the row shows a tick box. */
		isPicked?: (d: T) => boolean;
		/** The tick box was toggled for a drive. */
		onpick?: (d: T) => void;
	} = $props();

	const groups = $derived(dayGroups(drives));
	const keyOf = (d: T) => `${d.device ?? ''}:${d.startedAt}`;
	const byKey = $derived(new Map(drives.map((d) => [keyOf(d), d])));
	const slide = $derived(
		marks && {
			isOn: (k: string) => marks.on(byKey.get(k)!),
			onslide: (keys: string[], on: boolean, end: boolean) =>
				marks.slide(
					keys.map((k) => byKey.get(k)!),
					on,
					end
				)
		}
	);
</script>

<div class="rows" use:slideMark={slide}>
	{#each groups as g (g.day)}
		<!-- With marks, the header marks (or, all marked, unmarks) the whole day. -->
		<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
		<div
			class="day"
			class:pick={!!marks}
			onclick={marks && (() => marks.slide(g.drives, !g.drives.every((d) => marks.on(d)), true))}
		>
			<span>{longDay(g.day)}</span>
			<span class="muted">{g.drives.length} · {fmtDistance(g.m)} · {fmtDuration(g.s)}</span>
		</div>
		{#each g.drives as d (keyOf(d))}
			<button
				class="row"
				class:pick={!!onpick}
				class:picked={isPicked?.(d)}
				data-start={d.startedAt}
				data-key={keyOf(d)}
				class:open={isOpen(d)}
				class:marked={marks?.on(d)}
				class:tagged={!!tag}
				onclick={(e) => {
					// The tick box is the selection's own; the row itself stays what it was.
					if (onpick && (e.target as Element).closest('.tick')) return onpick(d);
					if (marks) return marks.tap(d, e);
					onselect(d, e);
				}}
			>
				{#if onpick}
					<span class="tick" class:on={isPicked?.(d)} aria-hidden="true"></span>
				{/if}
				<span class="when">{clockAt(d.startedAt)}–{clockAt(d.endedAt)}{d.cut ? '+' : ''}</span>
				<span>{fmtDuration(d.durationS)}</span>
				<span class="km">{fmtDistance(d.distanceM)}</span>
				<span class="muted">Ø {avgKmh(d) ?? '–'} · max {d.maxKmh} km/h</span>
				{#if tag}<span class="tag">{@render tag(d)}</span>{/if}
			</button>
			{#if isOpen(d) && detail}{@render detail(d)}{/if}
		{/each}
	{/each}
</div>

<style>
	.rows {
		display: contents;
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
		/* Clicks and slides mark rows (slideMark); they must not select the text. */
		user-select: none;
		-webkit-touch-callout: none;
	}
	.day.pick {
		cursor: pointer;
	}
	.day.pick:hover {
		color: #fff;
	}
	.row {
		display: grid;
		grid-template-columns: 12.5em 5em 5.5em 1fr;
		align-items: baseline;
		gap: 8px;
		margin: 0 calc(-1 * var(--drive-bleed, 0px));
		padding: 7px var(--drive-bleed, 6px);
		width: calc(100% + 2 * var(--drive-bleed, 0px));
		background: none;
		border: none;
		border-radius: 0;
		color: #ddd;
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
		/* A drag over rows marks them (slideMark); it must not select their text. */
		user-select: none;
		-webkit-touch-callout: none;
	}
	.row.tagged {
		grid-template-columns: 12.5em 5em 5.5em 1fr auto;
	}
	/* With a tick box, the box takes the first column. */
	.row.pick {
		grid-template-columns: auto 12.5em 5em 5.5em 1fr;
	}
	.row.pick.tagged {
		grid-template-columns: auto 12.5em 5em 5.5em 1fr auto;
	}
	/* Picked first: an open row keeps its own look, the tick box shows the pick. */
	.row.picked {
		background: #232d3a;
		box-shadow: inset 3px 0 #6ab0ff;
	}
	.row:hover,
	.row.open {
		background: #2b2b2b;
	}
	.row.marked {
		background: #1f3a2c;
		box-shadow: inset 3px 0 #22c55e;
	}
	.row.open {
		box-shadow: inset 3px 0 #3b82f6;
	}
	.tick {
		align-self: center;
		width: 14px;
		height: 14px;
		border: 1px solid #555;
		border-radius: 3px;
		background: #1a1a1a;
	}
	.tick.on {
		background: #6ab0ff;
		border-color: #6ab0ff;
		/* The tick's check mark. */
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cpath d='M3 7.5l2.5 2.5L11 4.5' fill='none' stroke='%23101418' stroke-width='2'/%3E%3C/svg%3E");
		background-size: 12px 12px;
		background-position: center;
		background-repeat: no-repeat;
	}
	.when {
		white-space: nowrap;
	}
	.km {
		font-weight: 600;
		color: #fff;
	}
	.tag {
		white-space: nowrap;
		font-size: 12px;
		color: #aaa;
	}
	/* The list's own width, not the screen's: Replay's side panel is a phone's width. */
	@container (max-width: 560px) {
		.row,
		.row.tagged {
			grid-template-columns: auto auto 1fr;
			gap: 2px 10px;
		}
		.row.pick,
		.row.pick.tagged {
			grid-template-columns: auto auto auto 1fr;
		}
		.row .muted,
		.row .tag {
			grid-column: 1 / -1;
		}
	}
</style>
