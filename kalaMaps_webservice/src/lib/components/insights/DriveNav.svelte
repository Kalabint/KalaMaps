<!--
  The buttons of the one drive value shown alone (DriveChart): back to all rows,
  to the row above and below, and which one it is. The name comes last, so that
  no button moves as names of other lengths go by.
-->
<script module lang="ts">
	export interface RowNav {
		label: string;
		/** Its place among the rows, from 1. */
		at: number;
		of: number;
		/** -1 the row above, 1 the one below. */
		step: (d: number) => void;
		close: () => void;
	}
</script>

<script lang="ts">
	let { label, at, of, step, close }: RowNav = $props();
</script>

<span class="drive-nav">
	<button type="button" class="all" onclick={close}>
		<span class="material-icons" aria-hidden="true">view_agenda</span>All values
	</button>
	<button type="button" aria-label="Previous value" title="Up" onclick={() => step(-1)}>
		<span class="material-icons" aria-hidden="true">keyboard_arrow_up</span>
	</button>
	<span class="place">{at} of {of}</span>
	<button type="button" aria-label="Next value" title="Down" onclick={() => step(1)}>
		<span class="material-icons" aria-hidden="true">keyboard_arrow_down</span>
	</button>
	<span class="name">{label}</span>
</span>

<style>
	.drive-nav {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		max-width: 100%;
		font-size: 12px;
	}
	/* The shape of the chart bar's buttons. */
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		min-width: 30px;
		min-height: 26px;
		padding: 0;
		background: var(--km-surface);
		color: var(--km-text-3);
		border: 1px solid var(--km-border);
		border-radius: 4px;
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
	}
	.all {
		padding: 0 8px;
		margin-right: 4px;
	}
	/* A finger's size. */
	@media (pointer: coarse) {
		button {
			min-width: 36px;
			min-height: 32px;
		}
	}
	.material-icons {
		font-size: 16px;
	}
	.place {
		min-width: 7ch;
		text-align: center;
		color: var(--km-text-muted);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--km-text-strong);
		font-weight: 600;
	}
</style>
