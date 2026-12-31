<!--
  The line of actions for several devices, between the search row and the list.
  The page puts in its own text (.bulk-what), groups (.bulk-group) and buttons.
-->
<script lang="ts">
	/** One height whatever it says, so that no line below moves. */
	export let steady = false;
</script>

<div class="bulk" class:steady>
	<slot />
</div>

<style>
	.bulk {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.25rem;
		padding: 0.625rem 12px;
		background: var(--km-surface-sunk);
		border-bottom: 1px solid var(--km-line-faint);
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.bulk :global(.bulk-group) {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.bulk :global(.bulk-name) {
		margin-right: 0.15rem;
		color: var(--km-text-strong);
	}
	.bulk :global(button) {
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		border: 1px solid var(--km-border);
		background: transparent;
		color: inherit;
		font-size: inherit;
		cursor: pointer;
	}
	.bulk :global(button:hover:not(:disabled)) {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}
	.bulk :global(button:disabled) {
		opacity: 0.5;
		cursor: default;
	}
	.bulk :global(button.bulk-delete) {
		color: var(--km-danger);
		border-color: var(--km-danger-line);
	}
	.bulk :global(button.bulk-delete:hover:not(:disabled)) {
		color: var(--km-danger);
		border-color: var(--km-danger);
		background: var(--km-danger-wash);
	}
	.steady {
		box-sizing: border-box;
		height: 45px;
		align-content: center;
		padding-block: 0;
		column-gap: 0.75rem;
	}
	@media (max-width: 1023px) {
		/* tap targets */
		.bulk :global(button) {
			min-height: 44px;
			min-width: 44px;
			padding: 0 0.8rem;
		}
		.steady {
			height: 53px;
		}
		.steady :global(button) {
			padding: 0 0.6rem;
		}
	}
	/* two lines: what is selected, and under it the actions */
	@media (max-width: 599px) {
		.steady {
			height: 89px;
			row-gap: 0;
			column-gap: 0.5rem;
		}
		.steady :global(.bulk-what) {
			flex-basis: 100%;
			line-height: 36px;
		}
	}
	/* the narrowest phones: still two lines */
	@media (max-width: 359px) {
		.steady {
			padding-inline: 6px;
			column-gap: 0.25rem;
			font-size: 0.75rem;
		}
		.steady :global(.bulk-group) {
			gap: 0.25rem;
		}
		.steady :global(.bulk-name) {
			margin-right: 0;
		}
		.steady :global(button) {
			padding: 0 0.3rem;
		}
	}
</style>
