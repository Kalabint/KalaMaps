<!--
  A list of drives as day groups and rows, newest first as given: the markup
  DriveList and the merged list of several devices share. What a row does is
  the page's (onselect); a row marked open shows `detail` under it; `tag`
  puts a line of the page's own at the row's end (the merged list names the
  device there).
-->
<script lang="ts" generics="T extends Drive & { device?: string }">
	import type { Snippet } from 'svelte';
	import { dayGroups, avgKmh, type Drive } from '$lib/components/stats/DriveList.svelte';
	import { clockAt, longDay } from '$lib/utils/dateLabels';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';

	let {
		drives,
		isOpen,
		onselect,
		detail,
		tag
	}: {
		drives: readonly T[];
		/** Whether a row is the one shown open. */
		isOpen: (d: T) => boolean;
		onselect: (d: T) => void;
		detail?: Snippet<[T]>;
		tag?: Snippet<[T]>;
	} = $props();

	const groups = $derived(dayGroups(drives));
</script>

{#each groups as g (g.day)}
	<div class="day">
		<span>{longDay(g.day)}</span>
		<span class="muted">{g.drives.length} · {fmtDistance(g.m)} · {fmtDuration(g.s)}</span>
	</div>
	{#each g.drives as d (`${d.device ?? ''}:${d.startedAt}`)}
		<button
			class="row"
			data-start={d.startedAt}
			class:open={isOpen(d)}
			class:tagged={!!tag}
			onclick={() => onselect(d)}
		>
			<span class="when">{clockAt(d.startedAt)}–{clockAt(d.endedAt)}{d.cut ? '+' : ''}</span>
			<span>{fmtDuration(d.durationS)}</span>
			<span class="km">{fmtDistance(d.distanceM)}</span>
			<span class="muted">Ø {avgKmh(d) ?? '–'} · max {d.maxKmh} km/h</span>
			{#if tag}<span class="tag">{@render tag(d)}</span>{/if}
		</button>
		{#if isOpen(d) && detail}{@render detail(d)}{/if}
	{/each}
{/each}

<style>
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
	}
	.row {
		display: grid;
		grid-template-columns: 12.5em 5em 5.5em 1fr;
		align-items: baseline;
		gap: 8px;
		width: 100%;
		padding: 7px 6px;
		background: none;
		border: none;
		border-radius: 6px;
		color: #ddd;
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}
	.row.tagged {
		grid-template-columns: 12.5em 5em 5.5em 1fr auto;
	}
	.row:hover,
	.row.open {
		background: #2b2b2b;
	}
	.row.open {
		box-shadow: inset 3px 0 #3b82f6;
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
		.row .muted,
		.row .tag {
			grid-column: 1 / -1;
		}
	}
</style>
