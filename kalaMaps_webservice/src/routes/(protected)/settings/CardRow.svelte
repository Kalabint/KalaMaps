<!--
  A card opened under a table row: one cell across the table, as wide as what the table's
  .tscroll shows. The host renders it after the row it belongs to and marks that row with
  .km-open; which row is open is the host's state, so one is open at a time.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { colspan, children }: { colspan: number; children: Snippet } = $props();
</script>

<tr class="km-card-row">
	<td {colspan}>
		<div class="slot">{@render children()}</div>
	</td>
</tr>

<style>
	:global(.dtable tbody tr.km-open) {
		background: var(--km-surface-raised);
		box-shadow: inset 3px 0 0 var(--km-accent);
	}
	/* The slot is as wide as what the scroller shows, not as the table, and stays put when
	   the table is scrolled sideways. `clip`, unlike settings.css' `hidden`, is no scroll
	   container, so sticky still answers to the scroller. */
	:global(.tscroll:has(.km-card-row)) {
		container-type: inline-size;
	}
	:global(.dtable:has(.km-card-row)) {
		overflow: clip;
	}
	:global(.dtable tbody) tr.km-card-row td {
		padding: 0;
	}
	.slot {
		position: sticky;
		left: 0;
		box-sizing: border-box;
		width: calc(100cqw - 2px);
		padding: 0 12px 14px;
	}
	@media (max-width: 1023px) {
		:global(.dtable tbody) tr.km-card-row {
			display: block;
			padding: 0;
		}
		:global(.dtable tbody) tr.km-card-row td {
			display: block;
		}
	}
</style>
