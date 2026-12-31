<!--
  A list of drives as day groups and rows, newest first as given: the markup
  DriveList and the merged list of several devices share. What a row does is
  the page's (onselect); a row marked open shows `detail` under it; `tag`
  puts a line of the page's own at the row's end (the merged list names the
  device there). With `marks`, a click or tap on a row goes to the page's marks
  instead of onselect, a slide over rows marks them, and a day header marks its
  whole day. The host sets
  --drive-bleed to its own side padding: rows then reach the host's edges while
  their text stays on the host's inset.
-->
<script lang="ts" generics="T extends Drive & { device?: string }">
	import type { Snippet } from 'svelte';
	import { dayGroups, avgKmh, type Drive } from '$lib/components/insights/DriveList.svelte';
	import { driveTopKmh } from '$lib/utils/driveSummary';
	import { clockAt, longDay } from '$lib/utils/dateLabels';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { slideMark } from '$lib/utils/slideMark';
	import { places } from '$lib/stores/places';
	import { routeLabel } from '$lib/utils/places';
	import type { DriveMarks } from '$lib/utils/driveMarks';

	let {
		drives,
		isOpen,
		onselect,
		detail,
		tag,
		marks
	}: {
		drives: readonly T[];
		/** Whether a row is the one shown open. */
		isOpen: (d: T) => boolean;
		/** A row was clicked; the event rides along for the host's Ctrl/Shift handling. */
		onselect: (d: T, e: MouseEvent) => void;
		detail?: Snippet<[T]>;
		tag?: Snippet<[T]>;
		marks?: DriveMarks<T>;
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
			{@const route = routeLabel($places, d)}
			{@const top = driveTopKmh(d)}
			<button
				class="row"
				data-start={d.startedAt}
				data-key={keyOf(d)}
				class:open={isOpen(d)}
				class:marked={marks?.on(d)}
				class:tagged={!!tag}
				onclick={(e) => {
					if (marks) return marks.tap(d, e);
					onselect(d, e);
				}}
			>
				<span class="when">{clockAt(d.startedAt)}–{clockAt(d.endedAt)}{d.cut ? '+' : ''}</span>
				<span>{fmtDuration(d.durationS)}</span>
				<span class="km">{fmtDistance(d.distanceM)}</span>
				<span class="muted meta">
					{#if route}<span class="route" title={route}>{route}</span>{/if}
					<span class="speeds">Ø {avgKmh(d) ?? '–'}{top === null ? '' : ` · max ${top}`} km/h</span>
				</span>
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
		color: var(--km-text-faint-2);
		font-size: 12px;
	}
	.day {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin: 12px 0 4px;
		padding-bottom: 4px;
		border-bottom: 1px solid var(--km-divider-soft);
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
		color: var(--km-text-strong);
	}
	.row {
		display: grid;
		grid-template-columns: 12.5em 5em 5.5em minmax(0, 1fr);
		align-items: baseline;
		gap: 8px;
		margin: 0 calc(-1 * var(--drive-bleed, 0px));
		padding: 7px var(--drive-bleed, 6px);
		width: calc(100% + 2 * var(--drive-bleed, 0px));
		background: none;
		border: none;
		border-radius: 0;
		color: var(--km-text-2);
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
		/* A drag over rows marks them (slideMark); it must not select their text. */
		user-select: none;
		-webkit-touch-callout: none;
	}
	/* The places share the speeds' line: a name too long is cut, the row stays as tall. */
	.meta {
		display: flex;
		align-items: baseline;
		gap: 8px;
		min-width: 0;
		white-space: nowrap;
	}
	.route {
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--km-text-2);
	}
	.speeds {
		flex: none;
	}
	.row.tagged {
		grid-template-columns: 12.5em 5em 5.5em minmax(0, 1fr) auto;
	}
	.row:hover,
	.row.open {
		background: var(--km-surface);
	}
	.row.marked {
		background: var(--km-surface-marked);
		box-shadow: inset 3px 0 var(--km-series-green);
	}
	.row.open {
		box-shadow: inset 3px 0 var(--km-accent);
	}
	.when {
		white-space: nowrap;
	}
	.km {
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.tag {
		white-space: nowrap;
		font-size: 12px;
		color: var(--km-text-5);
	}
	/* The list's own width, not the screen's: Replay's side panel is a phone's width. */
	@container (max-width: 560px) {
		.row,
		.row.tagged {
			grid-template-columns: auto auto minmax(0, 1fr);
			gap: 2px 10px;
		}
		.row .muted,
		.row .tag {
			grid-column: 1 / -1;
		}
	}
</style>
